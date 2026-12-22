extends SceneTree

# Parity oracle for ranged targeting (web migration checklist 2.2):
# web/packages/engine/src/rules/{engagement,visibility,targeting,charge-targets}.ts,
# src/rules/shootingtypes/*.ts and src/validate/shoot.ts are checked against
# this file by web/packages/engine/test/targeting-goldens.test.ts.
#
# It calls Godot's REAL functions (RulesEngine statics, ShootingTypes,
# TerrainManager's 13.09 hidden gate through them) at GameConstants.edition 11
# and records inputs and outputs.
#
#   replay     every committed replay bundle in
#              web/packages/engine/test/fixtures/replay/ (asym/batch v2): the
#              state before each SHOOT action is rebuilt by the diff-only replay
#              the bundle defines (initial_snapshot + _replay_diffs +
#              unrecorded_diffs + phase-event state_diffs, applied with
#              GameState.apply_state_changes; --states-per-bundle SHOOT actions per
#              bundle, evenly spaced, default 3). The TS test rebuilds the same
#              state from the same bundle, so only the bundle id, the action
#              index and the outputs are stored. Per state: is_unit_engaged for
#              every unit, check_units_in_engagement_range for every opposing
#              pair; for every unit of the acting player (on the board) the
#              selectable shooting types (+ every type's reasons),
#              get_eligible_targets (full and first-match), and per enemy unit
#              explain_target_ineligibility, unit_sight_line,
#              _is_target_within_engagement_range, the friendly-engagement gate,
#              _get_min_distance_to_target_rules, unit_within_weapon_reach and
#              big_guns_never_tire_penalty_applies; for the SHOOT actor, per
#              weapon x enemy: _check_target_visibility,
#              get_eligible_shooter_models, validate_blast_targeting,
#              get_critical_hit_threshold, count_models_in_half_range and every
#              shooting type's weapon_allowed / target_allowed / hit_consequences;
#              validate_shoot of the recorded action and the 10.07 fail band of
#              each of its assignments.
#   generated  synthetic boards (stored whole): range / engagement-range /
#              vertical thresholds for round, oval and rectangular bases,
#              barricades, hidden models (13.09) against the 15"/12"/9"
#              detection ranges, Lone Operative / Psychic Veil / attached /
#              embarked targets, engaged shooters (pistols, close quarters,
#              Big Guns Never Tire), indirect fire with and without spotters,
#              validate_shoot error cases, charge targets; and sight-line
#              sweeps on every 11e terrain layout (the board stores the layout
#              id; TS loads it with src/data's TerrainLayouts).
#
# Codex: the bundles are Orks / Custodes games, so codex rules answer inside
# these functions. Every codex call reachable from them is recorded per state
# and unit under `codex` (non-neutral values only); the TS test registers them
# as ctx.codex hook implementations (src/codex/hooks.ts names).
#
# Global context besides the board, pinned per case: GameState.state is the
# case board (TerrainManager.is_model_hidden reads the live battle round /
# active player, CharacterAttachmentManager the live units), and
# TerrainManager.terrain_features is the case board's terrain (the hidden gate
# and EnhancedLineOfSight's empty-board fallback read it). Boards are deep
# copies: queries stamp loadouts in place (port-inventory §6 N17).
#
# Usage (from the repo root; the godot shim provides xvfb):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_targeting_goldens.gd -- \
#       --out=/abs/path/godot-targeting-goldens.json [--allow-dirty] [--states-per-bundle=3] [--max-states=N] [--only=<bundle substring>]
#   gzip -9 -n -c /abs/path/godot-targeting-goldens.json > web/packages/engine/test/fixtures/godot-targeting-goldens.json.gz
#
# Refuses a tree with tracked changes under 40k/ unless --allow-dirty
# (decision 9, .llm/web-migration-plan.md §10). Writer: data_goldens_lib.gd.
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib := preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-targeting-goldens"
const FORMAT_VERSION := 1
const TYPES := ["normal", "assault", "close_quarters", "indirect", "snap"]
const BUNDLE_DIR := "../web/packages/engine/test/fixtures/replay/"

var _out := ""
var _allow_dirty := false
var _max_states := 0
var _per_bundle := 3
var _only := ""
var _frames := 0
var _done := false
var re
var gs
var tm
var C := {}  # codex scripts

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
		elif s.begins_with("--max-states="):
			_max_states = int(s.split("=", true, 1)[1])
		elif s.begins_with("--states-per-bundle="):
			_per_bundle = int(s.split("=", true, 1)[1])
		elif s.begins_with("--only="):
			_only = s.split("=", true, 1)[1]
	if _out == "":
		_out = ProjectSettings.globalize_path("user://parity/godot-targeting-goldens.json")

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
		push_error("[Targeting] 40k/ has tracked changes: commit first or pass --allow-dirty")
		return 3
	re = root.get_node("RulesEngine")
	gs = root.get_node("GameState")
	tm = root.get_node("TerrainManager")
	GameConstants.edition = 11
	for pair in [["ork_ab", "orks/OrkAbilities11e"], ["ork_det", "orks/OrkDetachments11e"], ["ork_enh", "orks/OrkEnhancements11e"],
			["cus_ab", "custodes/CustodesAbilities"], ["cus_codex", "custodes/CustodesCodex11e"], ["cus_det", "custodes/CustodesDetachments"],
			["sw_ab", "space_wolves/SWAbilities11e"], ["sw_rules", "space_wolves/SWArmyRules11e"],
			["sm_a", "space_marines/SMAbilitiesA"], ["sm_b", "space_marines/SMAbilitiesB"], ["sm_c", "space_marines/SMAbilitiesC"],
			["sm_codex_b", "space_marines/SMCodexB"], ["sm_det_a", "space_marines/SMDetachmentsA"], ["sm_det_b", "space_marines/SMDetachmentsB"]]:
		C[pair[0]] = load("res://scripts/codex/%s.gd" % pair[1])
	var saved_state = gs.state
	var saved_terrain = tm.terrain_features
	var t0 := Time.get_ticks_msec()
	var doc := Lib.header("targeting", {"format_name": FORMAT, "format_version": FORMAT_VERSION})
	doc["generated"] = _generated_section()
	print("[Targeting] generated done (%d ms)" % (Time.get_ticks_msec() - t0))
	doc["replay"] = _replay_section()
	print("[Targeting] replay done (%d ms)" % (Time.get_ticks_msec() - t0))
	gs.state = saved_state
	tm.terrain_features = saved_terrain
	if not Lib.write_text(_out, Lib.to_json(doc)):
		return 1
	print("[Targeting] wrote %s (%d ms)" % [_out, Time.get_ticks_msec() - t0])
	return 0

# ---------------------------------------------------------------- context

## Point GameState / TerrainManager at `board`; `terrain` (Godot-typed) is what
## TerrainManager holds — for a full game snapshot it is state.board.terrain_features,
## which the rules functions reach through their TerrainManager fallback (a
## snapshot has no top-level terrain_features).
func _enter(board: Dictionary, terrain: Array) -> void:
	gs.state = board
	tm.terrain_features = terrain
	re.clear_los_memo()

func _v(v) -> Array:
	return [float(v.x), float(v.y)]

func _ids(d: Dictionary) -> Array:
	return d.keys()

# ---------------------------------------------------------------- codex

func _put(rec: Dictionary, key: String, value, neutral) -> void:
	if value != neutral:
		rec[key] = value

func _profiles_of(uid: String, board: Dictionary) -> Array:
	var ids: Array = []
	var uw = re.get_unit_weapons(uid, board)
	for mid in uw:
		for wid in uw[mid]:
			if not wid in ids:
				ids.append(wid)
	for w in board.units[uid].get("meta", {}).get("weapons", []):
		var wid = re._generate_weapon_id(str(w.get("name", "")), str(w.get("type", "")))
		if not wid in ids:
			ids.append(wid)
	var out: Array = []
	for wid in ids:
		out.append(re.get_weapon_profile(wid, board))
	out.append({})
	return out

## Every codex value the ported functions read (hook name -> value), non-neutral only.
func _codex_record(board: Dictionary) -> Dictionary:
	var out := {}
	for uid in board.get("units", {}):
		var u: Dictionary = board.units[uid]
		var r := {}
		_put(r, "conditional_lone_operative.ork", C.ork_ab.conditional_lone_operative(u), false)
		_put(r, "conditional_lone_operative.sw", C.sw_ab.conditional_lone_operative(u), false)
		_put(r, "conditional_lone_operative.sm", C.sm_a.conditional_lone_operative(u), false)
		_put(r, "cannot_be_hidden", C.ork_ab.cannot_be_hidden(u), false)
		var drb: float = float(C.ork_ab.detection_range_bonus(u)) + float(C.cus_ab.detection_range_bonus(u)) + float(C.sw_ab.detection_range_bonus(u)) \
			+ float(C.sm_det_a.detection_range_bonus(u)) + float(C.sm_b.detection_range_bonus(u)) + float(C.sm_c.detection_range_bonus(u)) + float(C.sm_a.detection_range_bonus(u))
		_put(r, "detection_range_bonus", drb, 0.0)
		_put(r, "grants_close_quarters", C.sm_codex_b.grants_close_quarters(u), false)
		_put(r, "unit_ranged_assault_11e", C.ork_det.unit_ranged_assault_11e(u), false)
		for what in ["advance_and_shoot", "fall_back_and_shoot"]:
			_put(r, "grants." + what, bool(C.cus_codex.grants(u, what)), false)
		_put(r, "may_select_advanced_unit_to_shoot", C.cus_codex.may_select_advanced_unit_to_shoot(u), false)
		_put(r, "ranged_attacks_have_assault.ork_det", C.ork_det.ranged_attacks_have_assault(u), false)
		_put(r, "ranged_attacks_have_assault.sw_rules", C.sw_rules.ranged_attacks_have_assault(u), false)
		_put(r, "ranged_attacks_have_assault.sw_ab", C.sw_ab.ranged_attacks_have_assault(u), false)
		_put(r, "ranged_attacks_have_assault.sm_c", C.sm_c.ranged_attacks_have_assault(u), false)
		_put(r, "fall_back_allows_shoot.cus_det", C.cus_det.fall_back_allows_shoot(u), false)
		_put(r, "fall_back_allows_shoot.ork_enh", C.ork_enh.fall_back_allows_shoot(u), false)
		_put(r, "fall_back_allows_shoot.sw_rules", C.sw_rules.fall_back_allows_shoot(u), false)
		_put(r, "full_range_rapid_fire", C.sm_det_b.full_range_rapid_fire(u), false)
		_put(r, "blocks_snap_shooting_at", C.cus_codex.blocks_snap_shooting_at(u), false)
		var w := {}
		for p in _profiles_of(uid, board):
			var wr := {}
			var rbi: float = float(C.ork_det.range_bonus_inches(u, p)) + float(C.cus_det.range_bonus_inches(u, p)) + float(C.sm_a.range_bonus_inches(u, p))
			_put(wr, "range_bonus_inches", rbi, 0.0)
			_put(wr, "range_bonus", float(C.ork_enh.range_bonus(u, p)), 0.0)
			_put(wr, "weapon_gets_close_quarters", C.sm_codex_b.weapon_gets_close_quarters(p, u), false)
			if not wr.is_empty():
				w[str(p.get("name", ""))] = wr
		if not w.is_empty():
			r["weapons"] = w
		if not r.is_empty():
			out[uid] = r
	return out

# ---------------------------------------------------------------- queries

func _alive(u: Dictionary) -> bool:
	for m in u.get("models", []):
		if m.get("alive", true):
			return true
	return false

func _sight(a: String, t: String, board: Dictionary) -> Dictionary:
	var sl = re.unit_sight_line(a, t, board)
	var o := {"has_los": sl.has_los, "from": _v(sl.from), "to": _v(sl.to)}
	if sl.has("block_at"):
		o["block_at"] = _v(sl.block_at)
	return o

func _types_record(uid: String, board: Dictionary) -> Dictionary:
	var o := {"available": ShootingTypes.available_for(uid, board)}
	var reasons := {}
	for t in TYPES:
		reasons[t] = ShootingTypes.get_type(t).eligible(uid, board).reasons
	o["reasons"] = reasons
	return o

func _eligible_record(e: Dictionary) -> Dictionary:
	var o := {}
	for tid in e:
		o[tid] = {"weapons_in_range": e[tid].weapons_in_range, "unit_name": e[tid].unit_name,
			"in_engagement_range": e[tid].in_engagement_range, "is_bgnt": e[tid].is_bgnt}
	return o

## Unit-level queries for `shooters` against every enemy unit (and ER over every opposing pair).
func _unit_queries(board: Dictionary, shooters: Array) -> Dictionary:
	var units: Dictionary = board.get("units", {})
	var out := {}
	var engaged := {}
	for uid in units:
		engaged[uid] = re.is_unit_engaged(uid, board)
	out["engaged"] = engaged
	var er_pairs := {}
	var ids := units.keys()
	for i in ids.size():
		for j in range(i + 1, ids.size()):
			var a = units[ids[i]]
			var b = units[ids[j]]
			if a.get("owner", 0) == b.get("owner", 0):
				continue
			if re.check_units_in_engagement_range(a, b, board):
				er_pairs["%s|%s" % [ids[i], ids[j]]] = true
	out["er_pairs"] = er_pairs
	var per := {}
	for sid in shooters:
		var s: Dictionary = units[sid]
		var rec := {}
		rec["types"] = _types_record(sid, board)
		rec["eligible"] = _eligible_record(re.get_eligible_targets(sid, board))
		rec["first_match"] = re.get_eligible_targets(sid, board, true).keys()
		rec["max_range"] = re.max_ranged_weapon_range_inches(sid, board)
		var vs := {}
		for tid in units:
			var t: Dictionary = units[tid]
			if t.get("owner", 0) == s.get("owner", 0):
				continue
			var ex = re.explain_target_ineligibility(sid, tid, board)
			vs[tid] = {
				"code": ex.code, "reason": ex.reason,
				"sight": _sight(sid, tid, board),
				"in_er": re._is_target_within_engagement_range(sid, tid, board),
				"friendly_eng": re._is_target_in_friendly_engagement(tid, sid, s.get("owner", 0), units, board),
				"min_dist": re._get_min_distance_to_target_rules(sid, tid, board),
				"reach": re.unit_within_weapon_reach(sid, tid, board),
				"bgnt_penalty": re.big_guns_never_tire_penalty_applies(s, t, board),
			}
		rec["vs"] = vs
		per[sid] = rec
	out["shooters"] = per
	return out

## Weapon-level queries for one actor.
func _weapon_queries(board: Dictionary, actor_id: String) -> Dictionary:
	var units: Dictionary = board.get("units", {})
	var actor: Dictionary = units[actor_id]
	var uw = re.get_unit_weapons(actor_id, board)
	var bearers := {}
	for mid in uw:
		for wid in uw[mid]:
			if not bearers.has(wid):
				bearers[wid] = []
			bearers[wid].append(mid)
	var out := {"unit_weapons": uw}
	var per := {}
	for wid in bearers:
		var profile = re.get_weapon_profile(wid, board)
		var wrec := {"has_indirect_fire": re.has_indirect_fire(wid, board), "cq": re._snap_is_close_quarters_weapon(wid, board)}
		var wa := {}
		for t in TYPES:
			var r = ShootingTypes.get_type(t).weapon_allowed(profile, actor, board)
			wa[t] = [r.allowed, r.reason]
		wrec["weapon_allowed"] = wa
		var vs := {}
		for tid in units:
			var t: Dictionary = units[tid]
			if t.get("owner", 0) == actor.get("owner", 0):
				continue
			var vis = re._check_target_visibility(actor_id, tid, wid, board)
			var esm = re.get_eligible_shooter_models(actor_id, wid, tid, board)
			var blast = re.validate_blast_targeting(actor_id, tid, wid, board)
			var ta := {}
			var hc := {}
			for ty in TYPES:
				var r = ShootingTypes.get_type(ty).target_allowed(actor_id, tid, profile, board)
				ta[ty] = [r.allowed, r.reason]
				hc[ty] = ShootingTypes.get_type(ty).hit_consequences(profile, actor_id, tid, board)
			vs[tid] = {
				"visible": vis.visible, "vis_reason": vis.reason,
				"esm": esm, "blast": blast,
				"crit": re.get_critical_hit_threshold(wid, actor, t, bearers[wid], board),
				"half": re.count_models_in_half_range(actor, t, wid, bearers[wid], board, false),
				"half_rf": re.count_models_in_half_range(actor, t, wid, bearers[wid], board, true),
				"target_allowed": ta, "hit": hc,
			}
		wrec["vs"] = vs
		per[wid] = wrec
	out["weapons"] = per
	return out

func _validate_record(action: Dictionary, board: Dictionary) -> Dictionary:
	var v = re.validate_shoot(action, board)
	var bands := []
	var actor_id := str(action.get("actor_unit_id", ""))
	for a in action.get("payload", {}).get("assignments", []):
		var tid := str(a.get("target_unit_id", ""))
		if board.get("units", {}).has(actor_id) and board.get("units", {}).has(tid):
			bands.append(re._indirect_hit_fail_band_11e(actor_id, tid, board))
		else:
			bands.append(null)
	return {"valid": v.valid, "errors": v.errors, "fail_bands": bands}

# ---------------------------------------------------------------- replay

func _read_bundle(path: String):
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.is_empty():
		return null
	var raw := bytes.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP)
	return JSON.parse_string(raw.get_string_from_utf8())

func _replay_section() -> Dictionary:
	var dir_abs := ProjectSettings.globalize_path("res://").path_join(BUNDLE_DIR).simplify_path()
	var files: Array = []
	var d := DirAccess.open(dir_abs)
	if d == null:
		push_error("[Targeting] no bundle dir %s" % dir_abs)
		return {}
	for f in d.get_files():
		if f.ends_with(".json.gz") and (_only == "" or _only in f):
			files.append(f)
	files.sort()
	var out := {}
	for f in files:
		var t0 := Time.get_ticks_msec()
		var B = _read_bundle(dir_abs.path_join(f))
		if B == null or int(B.get("version", 0)) != 2:
			push_error("[Targeting] cannot read %s" % f)
			continue
		out[f.trim_suffix(".json.gz")] = _bundle_cases(B)
		print("[Targeting] %s: %d states (%d ms)" % [f, out[f.trim_suffix(".json.gz")].size(), Time.get_ticks_msec() - t0])
	return out

func _bundle_cases(B: Dictionary) -> Array:
	var s: Dictionary = B.initial_snapshot.duplicate(true)
	var typed_terrain: Array = gs._restore_terrain_types(s.get("board", {}).get("terrain_features", []))
	var events_after := {}
	for ev in B.get("phase_events", []):
		var k := int(ev.after_action_index)
		if not events_after.has(k):
			events_after[k] = []
		events_after[k].append(ev)
	gs.state = s
	for ev in events_after.get(-1, []):
		gs.apply_state_changes(ev.get("state_diffs", []))
	var cases: Array = []
	var actions: Array = B.actions
	# The SHOOT actions sampled: --states-per-bundle evenly spaced over the game
	# (first and last included; <= 0 = every SHOOT), capped by --max-states.
	var shoots: Array = []
	for i in actions.size():
		if str(actions[i].action.get("type", "")) == "SHOOT":
			shoots.append(i)
	var picked := {}
	if _per_bundle <= 0 or shoots.size() <= _per_bundle:
		for i in shoots:
			picked[i] = true
	elif _per_bundle == 1:
		picked[shoots[0]] = true
	else:
		for j in _per_bundle:
			picked[shoots[int(round(float(j) * float(shoots.size() - 1) / float(_per_bundle - 1)))]] = true
	for i in actions.size():
		var e: Dictionary = actions[i]
		var act: Dictionary = e.action
		if picked.has(i) and (_max_states <= 0 or cases.size() < _max_states):
			var board: Dictionary = gs.state.duplicate(true)
			board["board"]["terrain_features"] = typed_terrain.duplicate(true)
			cases.append(_state_case(i, act, board, typed_terrain.duplicate(true)))
			gs.state = s  # _state_case pointed GameState at the copy
		gs.apply_state_changes(act.get("_replay_diffs", []))
		gs.apply_state_changes(e.get("unrecorded_diffs", []))
		for ev in events_after.get(i, []):
			gs.apply_state_changes(ev.get("state_diffs", []))
	return cases

## `board` is the canonical game state (as GameState.create_snapshot() hands it
## to the phases: units, board.terrain_features, meta, ...).
func _state_case(index: int, act: Dictionary, board: Dictionary, terrain: Array) -> Dictionary:
	_enter(board, terrain)
	var actor_id := str(act.get("actor_unit_id", ""))
	var player = board.units.get(actor_id, {}).get("owner", act.get("player", 0))
	var shooters: Array = []
	for uid in board.units:
		var u: Dictionary = board.units[uid]
		if u.get("owner", 0) == player and _alive(u) and u.get("embarked_in", null) == null:
			shooters.append(uid)
	var rec := {"index": index, "actor": actor_id}
	var t0 := Time.get_ticks_msec()
	rec["codex"] = _codex_record(board)
	var t1 := Time.get_ticks_msec()
	rec["units"] = _unit_queries(board, shooters)
	var t2 := Time.get_ticks_msec()
	if board.units.has(actor_id):
		rec["actor_weapons"] = _weapon_queries(board, actor_id)
	print("[Targeting]   state %d: codex %d ms, units %d ms, weapons %d ms" % [index, t1 - t0, t2 - t1, Time.get_ticks_msec() - t2])
	var clean_action := {"actor_unit_id": act.get("actor_unit_id", ""), "payload": {"assignments": act.get("payload", {}).get("assignments", [])}}
	rec["validate"] = _validate_record(clean_action, board)
	return rec

# ---------------------------------------------------------------- generated

const R32 := 25.196850393700785  # 32 mm base radius in px (32 / 25.4 / 2 * 40)

func _model(id: String, x: float, y: float, extra: Dictionary = {}) -> Dictionary:
	var m := {"id": id, "alive": true, "wounds": 2, "current_wounds": 2, "base_mm": 32, "base_type": "circular", "position": {"x": x, "y": y}}
	for k in extra:
		m[k] = extra[k]
	return m

func _w(name: String, rng: String, special: String = "", extra: Dictionary = {}) -> Dictionary:
	var w := {"name": name, "type": "Ranged", "range": rng, "attacks": "2", "ballistic_skill": "3", "strength": "4", "ap": "0", "damage": "1", "special_rules": special}
	for k in extra:
		w[k] = extra[k]
	return w

func _unit(id: String, owner: int, keywords: Array, models: Array, weapons: Array = [], extra: Dictionary = {}) -> Dictionary:
	var u := {"id": id, "owner": owner, "flags": {}, "attached_to": null, "embarked_in": null,
		"attachment_data": {"attached_characters": []},
		"meta": {"name": id, "display_name": id + " (D)", "keywords": keywords, "stats": {"toughness": 4, "save": 4, "wounds": 2}, "weapons": weapons, "abilities": []},
		"models": models}
	for k in extra:
		if k == "flags" or k == "meta":
			for kk in extra[k]:
				u[k][kk] = extra[k][kk]
		else:
			u[k] = extra[k]
	return u

func _rect_poly(cx: float, cy: float, w: float, h: float) -> Array:
	return [{"x": cx - w / 2, "y": cy - h / 2}, {"x": cx + w / 2, "y": cy - h / 2}, {"x": cx + w / 2, "y": cy + h / 2}, {"x": cx - w / 2, "y": cy + h / 2}]

## A generated case: the board is stored as given (JSON form); Godot queries a typed deep copy.
func _gen_case(id: String, board: Dictionary, shooters: Array, actions: Array = [], weapon_actor: String = "") -> Dictionary:
	var input: Dictionary = board.duplicate(true)
	var b: Dictionary = board.duplicate(true)
	b["terrain_features"] = gs._restore_terrain_types(b.get("terrain_features", []))
	if not b.has("meta"):
		b["meta"] = {"battle_round": 2, "active_player": 1}
	if not input.has("meta"):
		input["meta"] = b.meta.duplicate(true)
	_enter(b, b.terrain_features)
	var rec := {"id": id, "board": input}
	rec["codex"] = _codex_record(b)
	rec["units"] = _unit_queries(b, shooters)
	if weapon_actor != "":
		rec["weapon_actor"] = weapon_actor
		rec["actor_weapons"] = _weapon_queries(b, weapon_actor)
	var vals: Array = []
	for a in actions:
		vals.append(_validate_record(a, b))
	rec["actions"] = actions
	rec["validate"] = vals
	var charges := {}
	for sid in shooters:
		var ct := {}
		for tid in b.units:
			if tid != sid:
				ct[tid] = re.charge_target_ineligibility_reason(sid, tid, b)
		charges[sid] = {"within_12": _ids(re.charge_targets_within_12(sid, b)), "reasons": ct}
	rec["charge"] = charges
	return rec

func _generated_section() -> Array:
	var cases: Array = []
	cases.append_array(_gen_thresholds())
	cases.append_array(_gen_engagement())
	cases.append_array(_gen_hidden())
	cases.append_array(_gen_special_targets())
	cases.append_array(_gen_validate())
	cases.append_array(_gen_layouts())
	return cases

## Range thresholds: a 24" gun, the target's edge at 24" +- tiny steps, three base shapes.
func _gen_thresholds() -> Array:
	var out: Array = []
	var shapes := [
		{"base_mm": 32, "base_type": "circular"},
		{"base_mm": 60, "base_type": "oval", "base_dimensions": {"length": 75, "width": 42}, "rotation": 0.6},
		{"base_mm": 100, "base_type": "rectangular", "base_dimensions": {"length": 100, "width": 60}, "rotation": 1.1},
	]
	var steps := [-1.0, -0.25, -0.01, 0.0, 0.01, 0.25, 1.0]
	for si in shapes.size():
		for dx in steps:
			var tx: float = 400.0 + 24.0 * 40.0 + 2.0 * R32 + dx
			if si > 0:
				tx += 15.0  # non-circular: an arbitrary offset near the threshold
			var target_model := _model("t0", tx, 600.0, shapes[si])
			var board := {"units": {
				"S": _unit("S", 1, ["INFANTRY"], [_model("s0", 400.0, 600.0), _model("s1", 400.0, 650.0)],
					[_w("Gun", "24"), _w("Short Gun", "12", "pistol"), _w("Lobber", "36", "indirect fire"), _w("Rapid", "24", "rapid fire 1"), _w("Melter", "24", "melta 2")]),
				"T": _unit("T", 2, ["INFANTRY"], [target_model, _model("t1", tx + 60.0, 650.0)]),
			}, "terrain_features": []}
			out.append(_gen_case("range_%d_%s" % [si, str(dx)], board, ["S"], [], "S"))
	return out

## Engagement range: 2" edge thresholds, vertical 5", barricades (2"), engaged shooters.
func _gen_engagement() -> Array:
	var out: Array = []
	var er_px := 2.0 * 40.0 + 2.0 * R32
	for dx in [-0.5, -0.01, 0.0, 0.01, 0.5]:
		for elev in [0.0, 5.0, 5.01]:
			var board := {"units": {
				"S": _unit("S", 1, ["INFANTRY"], [_model("s0", 400.0, 400.0)], [_w("Bolter", "24"), _w("Pistol", "12", "pistol"), _w("Frag", "24", "blast")], {"flags": {"in_engagement": true}}),
				"V": _unit("V", 1, ["VEHICLE"], [_model("v0", 400.0, 900.0, {"base_mm": 100})], [_w("Cannon", "48"), _w("Stubber", "24", "close quarters"), _w("Demo", "24", "blast")]),
				"E": _unit("E", 2, ["INFANTRY"], [_model("e0", 400.0 + er_px + dx, 400.0, {"elevation": elev})]),
				"EV": _unit("EV", 2, ["VEHICLE"], [_model("ev0", 400.0 + 100.0 / 25.4 * 20.0 + R32 + 2.0 * 40.0 + dx, 900.0, {"base_mm": 100})]),
				"F": _unit("F", 2, ["INFANTRY"], [_model("f0", 400.0, 1500.0)]),
			}, "terrain_features": []}
			out.append(_gen_case("er_%s_%s" % [str(dx), str(elev)], board, ["S", "V"], [], "S"))
	# barricade between (11e: still 2"), and a second friendly engaged with the target (friendly-engagement gate)
	for gap in [1.5, 1.99, 2.01, 2.5]:
		var bx: float = 400.0 + R32 + gap * 20.0
		var board := {"units": {
			"S": _unit("S", 1, ["INFANTRY"], [_model("s0", 400.0, 400.0)], [_w("Bolter", "24"), _w("Frag", "24", "blast")]),
			"S2": _unit("S2", 1, ["INFANTRY"], [_model("s20", 400.0, 1200.0)], [_w("Bolter", "24")]),
			"E": _unit("E", 2, ["INFANTRY"], [_model("e0", 400.0 + 2.0 * R32 + gap * 40.0, 400.0)]),
			"EV": _unit("EV", 2, ["MONSTER"], [_model("ev0", 600.0, 1200.0 - R32 - 2.0 * 40.0 - 50.0 / 25.4 * 20.0 + 1.0, {"base_mm": 50})]),
		}, "terrain_features": [{"id": "barricade-1", "type": "barricade", "height_category": "low", "polygon": _rect_poly(bx, 400.0, 6.0, 120.0)}]}
		out.append(_gen_case("barricade_%s" % str(gap), board, ["S", "S2"], [], "S"))
	return out

## 13.09 hidden: INFANTRY in a dense ruin, observers at 8..16" with and without Gone to Ground.
func _gen_hidden() -> Array:
	var out: Array = []
	var ruin := {"id": "ruin-1", "type": "ruins", "piece_class": "area", "category": "dense", "height_category": "tall", "traits": ["obscuring"], "polygon": _rect_poly(1000.0, 1000.0, 240.0, 240.0)}
	var wall := {"id": "wall-1", "type": "ruins", "piece_class": "feature", "category": "dense", "height_category": "tall", "polygon": _rect_poly(1000.0, 1180.0, 300.0, 20.0)}
	for dist_in in [8.0, 9.5, 11.9, 12.1, 14.9, 15.1, 16.0]:
		for variant in ["plain", "shot_recently", "last_shot", "detect10", "vehicle", "wall"]:
			var target_flags := {}
			var kws := ["INFANTRY"]
			var abilities := []
			if variant == "shot_recently":
				target_flags["shot_recently"] = true
			elif variant == "last_shot":
				target_flags["last_shot_idx"] = 4  # battle_round 2, player 1 -> cur 4
			elif variant == "detect10":
				abilities = [{"name": "Detection Range 10\""}]
			elif variant == "vehicle":
				kws = ["VEHICLE"]
			var terrain := [ruin]
			var sy: float = 1000.0 + (dist_in * 40.0 + 2.0 * R32) if variant != "wall" else 1000.0 + (dist_in * 40.0 + 2.0 * R32)
			if variant == "wall":
				terrain = [ruin, wall]
			var board := {"units": {
				"S": _unit("S", 1, ["INFANTRY"], [_model("s0", 1000.0, sy), _model("s1", 1300.0, sy)], [_w("Gun", "36")], {"flags": {"remained_stationary": true}}),
				"H": _unit("H", 2, kws, [_model("h0", 1000.0, 1000.0)], [], {"flags": target_flags, "meta": {"abilities": abilities}}),
			}, "terrain_features": terrain, "meta": {"battle_round": 2, "active_player": 1}}
			out.append(_gen_case("hidden_%s_%s" % [str(dist_in), variant], board, ["S"], [], "S"))
	return out

## Lone Operative / Psychic Veil / attached / embarked / destroyed / friendly targets; indirect fire spotters.
func _gen_special_targets() -> Array:
	var out: Array = []
	for dist_in in [5.9, 6.1, 11.9, 12.1, 17.9, 18.1]:
		var y: float = 400.0 + dist_in * 40.0 + 2.0 * R32
		var board := {"units": {
			"S": _unit("S", 1, ["INFANTRY"], [_model("s0", 400.0, 400.0)], [_w("Long Gun", "48"), _w("Mortar", "48", "indirect fire")]),
			"LO": _unit("LO", 2, ["INFANTRY", "CHARACTER"], [_model("lo0", 400.0, y)], [], {"meta": {"abilities": [{"name": "Lone Operative"}]}}),
			"LO6": _unit("LO6", 2, ["INFANTRY", "CHARACTER"], [_model("lo60", 600.0, y)], [], {"meta": {"abilities": ["Lone Operative 6\""]}}),
			"LOA": _unit("LOA", 2, ["INFANTRY", "CHARACTER"], [_model("loa0", 800.0, y)], [], {"meta": {"abilities": [{"name": "Lone Operative"}]}, "attachment_data": {"attached_characters": ["X"]}}),
			"PV": _unit("PV", 2, ["INFANTRY"], [_model("pv0", 1000.0, y)], [], {"flags": {"effect_psychic_veil": true}}),
			"AT": _unit("AT", 2, ["INFANTRY", "CHARACTER"], [_model("at0", 1200.0, y)], [], {"attached_to": "BG"}),
			"BG": _unit("BG", 2, ["INFANTRY"], [_model("bg0", 1200.0, y + 40.0)], [], {"attachment_data": {"attached_characters": ["AT"]}}),
			"EMB": _unit("EMB", 2, ["INFANTRY"], [_model("emb0", 1400.0, y)], [], {"embarked_in": "TRUKK"}),
			"DEAD": _unit("DEAD", 2, ["INFANTRY"], [_model("d0", 1500.0, y, {"alive": false})]),
			"AIR": _unit("AIR", 2, ["AIRCRAFT", "VEHICLE", "FLY"], [_model("air0", 1600.0, y)]),
			"F": _unit("F", 1, ["INFANTRY"], [_model("f0", 200.0, 400.0)]),
		}, "terrain_features": []}
		out.append(_gen_case("special_%s" % str(dist_in), board, ["S", "F"], [], "S"))
	# indirect fire: a wall blocks the mortar; spotter sees / does not see; stationary or not
	for stationary in [false, true]:
		for spot in [[700.0, 1400.0], [400.0, 420.0]]:
			var board := {"units": {
				"M": _unit("M", 1, ["INFANTRY"], [_model("m0", 400.0, 400.0)], [_w("Mortar", "48", "indirect fire"), _w("Rifle", "24")], {"flags": {"remained_stationary": stationary}}),
				"SP": _unit("SP", 1, ["INFANTRY"], [_model("sp0", spot[0], spot[1])]),
				"FOE": _unit("FOE", 2, ["INFANTRY"], [_model("f0", 400.0, 1400.0), _model("f1", 440.0, 1400.0), _model("f2", 360.0, 1400.0)]),
			}, "terrain_features": [{"id": "wall", "type": "ruins", "height_category": "tall", "polygon": _rect_poly(400.0, 700.0, 400.0, 20.0)}]}
			var act := {"actor_unit_id": "M", "payload": {"assignments": [{"weapon_id": "mortar_ranged", "target_unit_id": "FOE", "model_ids": ["m0"]}]}}
			var act2 := {"actor_unit_id": "M", "payload": {"assignments": [{"weapon_id": "rifle_ranged", "target_unit_id": "FOE", "model_ids": ["m0"]}]}}
			out.append(_gen_case("indirect_%s_%s" % [str(stationary), str(spot[1])], board, ["M", "SP"], [act, act2], "M"))
	return out

## validate_shoot error paths and the shooting types on engaged / advanced / fell-back shooters.
func _gen_validate() -> Array:
	var out: Array = []
	var flag_sets := [{}, {"advanced": true}, {"fell_back": true, "cannot_shoot": true}, {"cannot_shoot": true},
		{"in_engagement": true}, {"fell_back": true, "cannot_shoot": true, "effect_fall_back_and_shoot": true},
		{"advanced": true, "effect_advance_and_shoot": true}, {"cannot_shoot": true, "fell_back": true, "performing_action": "x"},
		{"effect_deck_fraggers": true}, {"effect_grant_blast": true}, {"effect_blitza_fire": true}]
	for fi in flag_sets.size():
		var squad := _unit("SQ", 1, ["INFANTRY"], [_model("m0", 400.0, 400.0, {"model_type": "sarge"}), _model("m1", 440.0, 400.0, {"model_type": "trooper"}), _model("m2", 480.0, 400.0)],
			[_w("Boltgun", "24"), _w("Hand Pistol", "12", "pistol"), _w("Assault Rifle", "24", "assault"), _w("Frag Launcher", "24", "blast"), _w("Hunter Gun", "36", "anti-vehicle 4+", {"keywords": ["HUNTER"]}),
				_w("Krak Once", "24", "one shot"), _w("Converter", "24", "conversion 4+")],
			{"flags": flag_sets[fi], "meta": {"model_profiles": {"sarge": {"label": "Sergeant", "weapons": ["Boltgun", "Hand Pistol", "Krak Once", "Converter"]}, "trooper": {"label": "Trooper", "weapons": ["Assault Rifle", "Frag Launcher"]}}}})
		squad.flags["one_shot_fired"] = {"m0": ["krak_once_ranged"]}
		var board := {"units": {
			"SQ": squad,
			"TK": _unit("TK", 1, ["VEHICLE"], [_model("tk0", 400.0, 1400.0, {"base_mm": 100})], [_w("Battle Cannon", "48"), _w("Hull Stubber", "24", "close quarters"), _w("Demolisher", "24", "blast")], {"flags": flag_sets[fi]}),
			"FOE": _unit("FOE", 2, ["INFANTRY"], [_model("f0", 470.0, 400.0)]),
			"FTK": _unit("FTK", 2, ["VEHICLE"], [_model("ft0", 1400.0, 400.0, {"base_mm": 100})]),
			"FAR": _unit("FAR", 2, ["INFANTRY"], [_model("ff0", 400.0, 2000.0)]),
			"CL": _unit("CL", 2, ["INFANTRY"], [_model("c0", 1000.0, 1200.0)]),
			"FR": _unit("FR", 1, ["INFANTRY"], [_model("fr0", 1000.0, 1250.0)]),
		}, "terrain_features": []}
		var acts: Array = []
		for wid in ["boltgun_ranged", "hand_pistol_ranged", "assault_rifle_ranged", "frag_launcher_ranged", "hunter_gun_ranged", "krak_once_ranged", "converter_ranged", "nope_ranged", ""]:
			for tid in ["FOE", "FTK", "FAR", "CL", "FR", "", "GHOST"]:
				acts.append({"actor_unit_id": "SQ", "payload": {"assignments": [{"weapon_id": wid, "target_unit_id": tid, "model_ids": ["m0", "m1", "m2"]}]}})
		acts.append({"actor_unit_id": "SQ", "payload": {"assignments": [
			{"weapon_id": "boltgun_ranged", "target_unit_id": "FTK", "model_ids": ["m0"]},
			{"weapon_id": "hand_pistol_ranged", "target_unit_id": "FTK", "model_ids": ["m0"]}]}})
		acts.append({"actor_unit_id": "SQ", "payload": {"assignments": []}})
		acts.append({"actor_unit_id": "", "payload": {"assignments": [{"weapon_id": "boltgun_ranged", "target_unit_id": "FOE"}]}})
		acts.append({"actor_unit_id": "NOBODY", "payload": {"assignments": [{"weapon_id": "boltgun_ranged", "target_unit_id": "FOE"}]}})
		for wid in ["battle_cannon_ranged", "hull_stubber_ranged", "demolisher_ranged"]:
			for tid in ["FOE", "FTK", "FAR", "CL"]:
				acts.append({"actor_unit_id": "TK", "payload": {"assignments": [{"weapon_id": wid, "target_unit_id": tid, "model_ids": ["tk0"]}]}})
		out.append(_gen_case("validate_%d" % fi, board, ["SQ", "TK"], acts, "SQ"))
		if fi != 0 and fi != 4:
			continue
		var board2: Dictionary = board.duplicate(true)
		board2.units.TK.models[0].position = {"x": 540.0, "y": 400.0}  # tank engaged with FOE
		out.append(_gen_case("validate_tank_engaged_%d" % fi, board2, ["SQ", "TK"], acts, "TK"))
	return out

## Sight lines on every 11e layout: 8 deterministic unit pairs per layout.
func _gen_layouts() -> Array:
	var out: Array = []
	var ids: Array = tm.get_all_layout_ids() if tm.has_method("get_all_layout_ids") else []
	var rng := RandomNumberGenerator.new()
	rng.seed = 22022
	for lid in ids:
		tm.load_terrain_layout(lid)
		var units := {}
		for k in 8:
			var owner := 1 if k % 2 == 0 else 2
			var kws: Array = [["INFANTRY"], ["VEHICLE"], ["MONSTER"], ["INFANTRY", "CHARACTER"]][k % 4]
			var cx := rng.randf_range(100.0, 1660.0)
			var cy := rng.randf_range(100.0, 2300.0)
			var models: Array = []
			var n := 1 + (k % 3)
			for mi in n:
				var extra := {}
				if k % 4 == 1:
					extra = {"base_mm": 100, "base_type": "rectangular", "base_dimensions": {"length": 120, "width": 70}, "rotation": rng.randf_range(0.0, 3.0)}
				elif k % 4 == 2:
					extra = {"base_mm": 90, "base_type": "oval", "base_dimensions": {"length": 90, "width": 52}, "rotation": rng.randf_range(0.0, 3.0)}
				models.append(_model("u%d_m%d" % [k, mi], cx + mi * 45.0, cy, extra))
			var weapons: Array = [_w("Gun", "30"), _w("Pistol", "12", "pistol")]
			if k == 6:
				weapons.append(_w("Arty", "60", "indirect fire"))
			units["U%d" % k] = _unit("U%d" % k, owner, kws, models, weapons)
		var board := {"units": units, "layout": lid, "meta": {"battle_round": 3, "active_player": 1}}
		var b: Dictionary = board.duplicate(true)
		b["terrain_features"] = tm.terrain_features.duplicate(true)
		_enter(b, b.terrain_features)
		var rec := {"id": "layout_%s" % lid, "board": board}
		rec["codex"] = _codex_record(b)
		rec["units"] = _unit_queries(b, ["U0", "U2", "U4", "U6"])
		rec["weapon_actor"] = "U0"
		rec["actor_weapons"] = _weapon_queries(b, "U0")
		rec["actions"] = []
		rec["validate"] = []
		rec["charge"] = {}
		out.append(rec)
	return out
