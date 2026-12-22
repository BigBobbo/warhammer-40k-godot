extends SceneTree

# Parity oracle for checklist item 2.7 (movement and fight rules): the 11e move
# types (scripts/rules/movetypes/*), MovementPhase.get_unit_movement and the
# pivot rules, RulesEngine's charge (12045-12921) and fight-eligibility
# (13120-13351) helpers, FightSequencer, ReactiveMove11e, the battle-shock /
# hazard primitives and coherency (AttackSequence.gd:143-429) with
# PhaseManager._enforce_coherency_11e.
#
# Output: a list of "scripts" the TS test (web/packages/engine/test/
# movement-fight-goldens.test.ts) replays against src/rules/{movetypes,
# movement, charge, fight, fight-sequencer, reactive-move, battleshock,
# coherency}.ts:
#   {op: "bundle", file}                  start replaying a committed replay
#                                         bundle (test/fixtures/...) diff-only
#   {op: "goto", index, when}             apply diffs up to just before /
#                                         after action `index`
#   {op: "state", state}                  a generated board (whole state)
#   {op: "hooks", set, unset}             codex answers in the current state
#                                         (only non-neutral ones; delta)
#   {op: "call", fn, args, out}           a rules call and its exact result
# RNG: every dice call names its seed (_re.RNGService.new(seed)).
#
# Usage (repo root; 40k/ must be committed: refuses a dirty tree unless
# --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_movement_fight_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-movement-fight-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-movement-fight-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-movement-fight-goldens"
const FORMAT_VERSION := 1
const FIXTURES := "../web/packages/engine/test/fixtures/"
const BUNDLES := [
	"replay-bundle-asym-1001.json.gz",
	"replay/g02_ovo_disruption_vs_priority_assets_3_4002.json.gz",
	"replay/g06_cvc_priority_assets_vs_reconnaissance_1_4006.json.gz",
	"replay/g09_ovc_purge_the_foe_vs_reconnaissance_1_4009.json.gz",
	"replay/g11_cvc_take_and_hold_mirror_2_4011.json.gz",
	"replay/g19_cvo_purge_the_foe_vs_priority_assets_1_4019.json.gz",
]
const MOVE_TYPES := ["remain_stationary", "normal", "advance", "fall_back", "ingress", "surge", "charge", "pile_in", "consolidation"]

const CusAb := "res://scripts/codex/custodes/CustodesAbilities.gd"
const CusDet := "res://scripts/codex/custodes/CustodesDetachments.gd"
const CusCodex := "res://scripts/codex/custodes/CustodesCodex11e.gd"
const SMAbC := "res://scripts/codex/space_marines/SMAbilitiesC.gd"
const SMDetA := "res://scripts/codex/space_marines/SMDetachmentsA.gd"
const SMCodex := "res://scripts/codex/space_marines/SMCodex11e.gd"
const SWDet := "res://scripts/codex/space_wolves/SWDetachments11e.gd"
const SWAb := "res://scripts/codex/space_wolves/SWAbilities11e.gd"
const OrkAb := "res://scripts/codex/orks/OrkAbilities11e.gd"
const OrkEnh := "res://scripts/codex/orks/OrkEnhancements11e.gd"
const OrkMove := "res://scripts/stratagems/ork_codex/OrkCodexMovement.gd"

var _out_path := ""
var _allow_dirty := false
var _max_bundles := 99
var _frames := 0
var _done := false

var _gs
var _re
var _tm
var _meas
var _steps: Array = []
var _hooks_now: Dictionary = {}
var _n_calls := 0
var _mp  # a MovementPhase instance (get_unit_movement)
var _seed := 1000

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--max-bundles="):
			_max_bundles = int(s.split("=", true, 1)[1])
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-movement-fight-goldens.json"
	print("[MoveFightGoldens] out=%s" % _out_path)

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
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[MoveFightGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node_or_null("GameState")
	_tm = root.get_node_or_null("TerrainManager")
	_meas = root.get_node_or_null("Measurement")
	_re = root.get_node_or_null("RulesEngine")
	if _gs == null or _tm == null or _meas == null:
		push_error("[MoveFightGoldens] autoloads missing")
		return 2
	var harness_edition: int = GameConstants.edition
	GameConstants.edition = 11
	var saved_state: Dictionary = _gs.state.duplicate(true)
	var saved_feats: Array = _tm.terrain_features.duplicate(true)
	_mp = load("res://phases/MovementPhase.gd").new()

	var n := 0
	for b in BUNDLES:
		if n >= _max_bundles:
			break
		n += 1
		if _run_bundle(str(b)) != 0:
			return 2
	_run_generated()

	_mp.free()
	_gs.state = saved_state
	_tm.terrain_features = saved_feats
	GameConstants.edition = harness_edition
	var out := {
		"header": Lib.header("movement_fight", {"format": FORMAT, "format_version": FORMAT_VERSION}),
		"steps": _steps,
		"counts": {"calls": _n_calls},
	}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[MoveFightGoldens] wrote %s (%d steps, %d calls)" % [_out_path, _steps.size(), _n_calls])
	return 0

# ───────────────────────────────────────────────────────── bundles ──

func _read_gz_json(path: String):
	var f := FileAccess.open(path, FileAccess.READ)
	if f == null:
		return null
	var raw := f.get_buffer(f.get_length())
	f.close()
	var txt := raw.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP).get_string_from_utf8()
	return JSON.parse_string(txt)

func _apply(diffs) -> void:
	if diffs is Array and not diffs.is_empty():
		_gs.apply_state_changes(diffs)

func _run_bundle(rel: String) -> int:
	var path := ProjectSettings.globalize_path("res://").path_join(FIXTURES + rel)
	var b = _read_gz_json(path)
	if not b is Dictionary:
		push_error("[MoveFightGoldens] cannot read %s" % path)
		return 2
	_steps.append({"op": "bundle", "file": rel})
	_hooks_now = {}
	_gs.state = (b.initial_snapshot as Dictionary).duplicate(true)
	_tm.terrain_features = _gs._restore_terrain_types(_gs.state.get("board", {}).get("terrain_features", []))
	var events := {}
	for ev in b.get("phase_events", []):
		var k := int(ev.after_action_index)
		if not events.has(k):
			events[k] = []
		events[k].append(ev)
	for ev in events.get(-1, []):
		_apply(ev.get("state_diffs", []))
	var actions: Array = b.actions
	var t0 := Time.get_ticks_msec()
	var c0 := _n_calls
	for i in actions.size():
		var e: Dictionary = actions[i]
		var act: Dictionary = e.action
		var t := str(act.get("type", ""))
		if t in ["BEGIN_NORMAL_MOVE", "BEGIN_ADVANCE", "BEGIN_FALL_BACK", "REMAIN_STATIONARY", "DECLARE_CHARGE", "APPLY_CHARGE_MOVE", "PILE_IN", "CONSOLIDATE", "SELECT_FIGHTER"]:
			_steps.append({"op": "goto", "index": i, "when": "before"})
			_probe_hooks()
			_bundle_before(t, act)
		_apply(act.get("_replay_diffs", []))
		_apply(e.get("unrecorded_diffs", []))
		if t in ["CONFIRM_UNIT_MOVE", "APPLY_CHARGE_MOVE", "PILE_IN", "CONSOLIDATE"]:
			_steps.append({"op": "goto", "index": i, "when": "after"})
			_probe_hooks()
			_bundle_after(t, act)
		for ev in events.get(i, []):
			_apply(ev.get("state_diffs", []))
	print("[MoveFightGoldens] %s: %d calls (%d ms)" % [rel, _n_calls - c0, Time.get_ticks_msec() - t0])
	return 0

func _actor(act: Dictionary) -> String:
	return str(act.get("actor_unit_id", act.get("unit_id", "")))

func _bundle_before(t: String, act: Dictionary) -> void:
	var uid := _actor(act)
	var st: Dictionary = _gs.state
	if not st.units.has(uid):
		return
	match t:
		"BEGIN_NORMAL_MOVE", "BEGIN_ADVANCE", "BEGIN_FALL_BACK", "REMAIN_STATIONARY":
			_call("available_for", [uid], MoveTypes.available_for(uid, st))
			for id in ["normal", "advance", "fall_back", "remain_stationary", "surge", "charge", "pile_in"]:
				_call("eligible", [id, uid], MoveTypes.get_type(id).eligible(uid, st))
			_call("select_mode", ["fall_back", uid, {}], MoveTypes.get_type("fall_back").select_mode(uid, st, {}))
			_call("unit_move", [uid], _mp.get_unit_movement(st.units[uid]))
			_call("check_unit_coherency", [uid], AttackSequence.check_unit_coherency(st.units[uid]))
			_seeded_before("advance", uid, {})
			if t == "BEGIN_FALL_BACK":
				_seeded_before("fall_back", uid, {"mode": "desperate_escape"})
		"DECLARE_CHARGE":
			_charge_queries(uid)
			_seeded_before("charge", uid, {})
		"APPLY_CHARGE_MOVE":
			var p: Dictionary = act.get("payload", {})
			var paths: Dictionary = p.get("per_model_paths", {})
			var targets: Array = p.get("target_unit_ids", [])
			for roll in [2, 6, 9, 12]:
				_call("validate_charge_paths", [uid, targets, roll, paths], _re.validate_charge_paths(uid, targets, roll, paths, st))
			var vpaths := {}
			for k in paths:
				var arr: Array = []
				for pt in paths[k]:
					arr.append(Vector2(float(pt[0]), float(pt[1])))
				vpaths[k] = arr
			for roll in [3, 7, 12]:
				_call("validate_charge_paths", [uid, targets, roll, vpaths], _re.validate_charge_paths(uid, targets, roll, vpaths, st))
			_call("charge_targets_within", [uid, 12.0], MoveTypes.get_type("charge")._targets_within(uid, st, 12.0))
		"PILE_IN":
			_fight_move_queries("pile_in", uid, act)
		"CONSOLIDATE":
			_fight_move_queries("consolidation", uid, act)
		"SELECT_FIGHTER":
			_fight_queries(uid)
	_unit_sweep()

## Every unit at once, compactly: [is_eligible_to_fight, End of Turn (attached)
## coherency offenders as "<unit>/<model>", group_battle_shocked].
func _unit_sweep() -> void:
	var st: Dictionary = _gs.state
	var out := {}
	for id in st.units:
		var offs: Array = []
		for o in AttackSequence.check_attached_unit_coherency(id, st.units).offenders:
			offs.append("%s/%s" % [o.unit_id, o.model_id])
		out[id] = [_re.is_eligible_to_fight(id, st), offs, AttackSequence.group_battle_shocked(id, st.units)]
	_call("unit_sweep", [], out)

func _bundle_after(t: String, act: Dictionary) -> void:
	var uid := _actor(act)
	var st: Dictionary = _gs.state
	if not st.units.has(uid):
		return
	_call("check_unit_coherency", [uid], AttackSequence.check_unit_coherency(st.units[uid]))
	_call("group_battle_shocked", [uid], AttackSequence.group_battle_shocked(uid, st.units))
	match t:
		"CONFIRM_UNIT_MOVE":
			for id in ["normal", "advance", "fall_back"]:
				_call("after_moving_conditions", [id, uid, {}], MoveTypes.get_type(id).after_moving_conditions(uid, st, {}))
			_call("after_moving_conditions", ["surge", uid, {"surge_target": ""}], MoveTypes.get_type("surge").after_moving_conditions(uid, st, {"surge_target": ""}))
		"APPLY_CHARGE_MOVE":
			var targets: Array = act.get("payload", {}).get("target_unit_ids", [])
			var ctx := {"charge_targets": targets}
			_call("after_moving_conditions", ["charge", uid, ctx], MoveTypes.get_type("charge").after_moving_conditions(uid, st, ctx))
			_call("after_moving_effects", ["charge", uid, {}], MoveTypes.get_type("charge").after_moving_effects(uid, {}))
			_fight_queries(uid)
		"PILE_IN", "CONSOLIDATE":
			var id := "pile_in" if t == "PILE_IN" else "consolidation"
			var tmpl = MoveTypes.get_type(id)
			var ctx: Dictionary = tmpl.before_moving(uid, st, null, {})
			_call("before_moving", [id, uid, {}, -1], ctx)
			_call("after_moving_conditions", [id, uid, ctx], tmpl.after_moving_conditions(uid, st, ctx))
	_call("enforce_coherency", [], _enforce_coherency_dry(st.units))
	_unit_sweep()

func _seeded_before(id: String, uid: String, ctx: Dictionary) -> void:
	_seed += 1
	var rng = _re.RNGService.new(_seed)
	_call("before_moving", [id, uid, ctx, _seed], MoveTypes.get_type(id).before_moving(uid, _gs.state, rng, ctx))

func _charge_queries(uid: String) -> void:
	var st: Dictionary = _gs.state
	var cm = MoveTypes.get_type("charge")
	_call("eligible", ["charge", uid], cm.eligible(uid, st))
	_call("eligible_to_charge", [uid], _re.eligible_to_charge(uid, st))
	_call("charge_targets_within_12", [uid], _re.charge_targets_within_12(uid, st))
	_call("closest_enemy_inches", [uid], cm._closest_enemy_inches(uid, st))
	for roll in range(2, 13):
		var c: float = ChargeMove11e.selectable_distance_ceiling(float(roll))
		_call("charge_targets_within", [uid, c], cm._targets_within(uid, st, c))
	for tid in st.units:
		if int(st.units[tid].get("owner", 0)) != int(st.units[uid].get("owner", 0)):
			_call("charge_target_ineligibility_reason", [uid, tid], _re.charge_target_ineligibility_reason(uid, tid, st))

func _fight_queries(uid: String) -> void:
	var st: Dictionary = _gs.state
	_call("fight_targets", [uid], _re.fight_targets_in_engagement(uid, st))
	_call("melee_indices", [uid], _re.get_eligible_melee_model_indices(st.units[uid], st))
	_call("can_unit_pile_in", [uid], _re.can_unit_pile_in(uid, st))
	_call("eligible", ["pile_in", uid], MoveTypes.get_type("pile_in").eligible(uid, st))
	_call("eligible", ["consolidation", uid], MoveTypes.get_type("consolidation").eligible(uid, st))

func _fight_move_queries(id: String, uid: String, act: Dictionary) -> void:
	var st: Dictionary = _gs.state
	var tmpl = MoveTypes.get_type(id)
	_call("eligible", [id, uid], tmpl.eligible(uid, st))
	var ctx_in := {}
	if id == "consolidation":
		_call("select_mode", [id, uid, {}], tmpl.select_mode(uid, st, {}))
		_call("objective_candidates_scored", [uid], tmpl.objective_candidates_scored(uid, st))
		if act.has("chosen_objective"):
			ctx_in["chosen_objective"] = act.chosen_objective
	var ctx: Dictionary = tmpl.before_moving(uid, st, null, ctx_in)
	_call("before_moving", [id, uid, ctx_in, -1], ctx)
	var models: Array = st.units[uid].get("models", [])
	var mv: Dictionary = act.get("movements", {})
	for k in mv:
		var idx := int(k)
		if idx < 0 or idx >= models.size():
			continue
		var np = mv[k]
		_call("model_move_allowed", [id, uid, idx, np, ctx], tmpl.model_move_allowed(uid, models[idx], np, st, ctx))
	_fight_queries(uid)
	_call("fight_pivot_cost", [uid, 0], _fight_pivot_cost(st.units[uid], models[0] if not models.is_empty() else {}))

# ───────────────────────────────────────────────── codex probes ──

## Every codex answer the ported rules can ask for, keyed "<hook>|<unit_id>",
## non-neutral values only; emits the delta against the last probe.
func _probe_hooks() -> void:
	var now := {}
	var st: Dictionary = _gs.state
	for uid in st.get("units", {}):
		var u: Dictionary = st.units[uid]
		var mb: float = 0.0
		for v in [float(load(CusDet).move_bonus_inches(u)), float(load(SWDet).move_bonus_inches(u)), float(load(SMDetA).move_bonus_inches(u))]:
			if v > 0.0:
				mb += v
		if mb != 0.0:
			now["move_bonus_inches|" + uid] = mb
		var mm: float = float(load(OrkAb).move_modifier(u)) + float(load(CusAb).move_modifier(u))
		if mm != 0.0:
			now["move_modifier|" + uid] = mm
		if bool(load(SMCodex).ignores_move_penalties(u)):
			now["ignores_move_penalties|" + uid] = true
		if bool(load(CusAb).blocks_charge(u)) or bool(load(SMAbC).blocks_charge(u)):
			now["blocks_charge|" + uid] = true
		if bool(EffectPrimitivesData.has_effect_advance_and_charge(u)):
			now["advance_allows_charge|" + uid] = true
		if bool(EffectPrimitivesData.has_effect_fall_back_and_charge(u)):
			now["fall_back_allows_charge|" + uid] = true
		if bool(load(CusDet).has_fights_first(u)):
			now["has_fights_first|" + uid] = true
		if bool(load(SMAbC).group_fights_first(u)):
			now["group_fights_first|" + uid] = true
		if bool(load(CusDet).any_consolidation_mode(uid)):
			now["any_consolidation_mode|" + uid] = true
		if bool(load(CusCodex).consolidation_objective_override(uid)):
			now["consolidation_objective_override|" + uid] = true
		var fmc := float(load(CusDet).fight_move_cap(uid, 3.0))
		if fmc != 3.0:
			now["fight_move_cap|" + uid] = fmc
		if bool(load(OrkMove).where_dya_fink_forces_desperate_escape(uid, st)):
			now["where_dya_fink_forces_desperate_escape|" + uid] = true
		if bool(load(OrkEnh).forces_desperate_escape(uid, st)):
			now["forces_desperate_escape|" + uid] = true
		var cq := str(load(CusAb).corner_the_quarry_source(uid, st))
		if cq != "":
			now["corner_the_quarry_source|" + uid] = cq
		var sf := str(load(SWAb).savage_frenzy_source(uid, st))
		if sf != "":
			now["savage_frenzy_source|" + uid] = sf
		var hm := int(load(CusAb).corner_the_quarry_hazard_modifier(uid, st))
		if hm != 0:
			now["corner_the_quarry_hazard_modifier|" + uid] = hm
		hm = int(load(SWAb).savage_frenzy_hazard_modifier(uid, st))
		if hm != 0:
			now["savage_frenzy_hazard_modifier|" + uid] = hm
		hm = int(load(OrkEnh).desperate_escape_hazard_modifier(uid, st))
		if hm != 0:
			now["desperate_escape_hazard_modifier|" + uid] = hm
		var wx: Dictionary = load(OrkMove).where_dya_fink_extra_hazard(uid, st)
		if int(wx.get("count", 0)) != 0:
			now["where_dya_fink_extra_hazard|" + uid] = wx
	var set_d := {}
	var unset: Array = []
	for k in now:
		if not _hooks_now.has(k) or JSON.stringify(_hooks_now[k]) != JSON.stringify(now[k]):
			set_d[k] = now[k]
	for k in _hooks_now:
		if not now.has(k):
			unset.append(k)
	_hooks_now = now
	if not set_d.is_empty() or not unset.is_empty():
		_steps.append({"op": "hooks", "set": set_d.duplicate(true), "unset": unset})

# ───────────────────────────────────────────────────── helpers ──

func _call(fn: String, args: Array, out) -> void:
	_n_calls += 1
	_steps.append({"op": "call", "fn": fn, "args": _copy(args), "out": _copy(out)})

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

static func _copy(v):
	if v is Dictionary or v is Array:
		return v.duplicate(true)
	return v

## PhaseManager._enforce_coherency_11e on a copy: the removal diffs and log.
func _enforce_coherency_dry(units_in: Dictionary) -> Dictionary:
	var units: Dictionary = units_in.duplicate(true)
	var pm = root.get_node("PhaseManager")
	var diffs: Array = []
	var removed_all: Array = []
	for unit_id in units:
		var unit = units[unit_id]
		if unit.get("attached_to", null) != null or unit.get("embarked_in", null) != null:
			continue
		var removed: Array = []
		var coh = AttackSequence.check_attached_unit_coherency(str(unit_id), units)
		for _i in range(int(coh.get("model_count", 0))):
			if coh.coherent:
				break
			var offender = pm._most_isolated_offender_11e(coh.group_ids, units, coh.offenders)
			var ou := str(offender.get("unit_id", ""))
			var om := str(offender.get("model_id", ""))
			var oms: Array = units.get(ou, {}).get("models", [])
			var changes: Array = []
			for mi in range(oms.size()):
				if str(oms[mi].get("id", mi)) == om:
					changes.append({"op": "set", "path": "units.%s.models.%d.alive" % [ou, mi], "value": false})
					changes.append({"op": "set", "path": "units.%s.models.%d.current_wounds" % [ou, mi], "value": 0})
					oms[mi]["alive"] = false
					oms[mi]["current_wounds"] = 0
					break
			if changes.is_empty():
				break
			diffs.append_array(changes)
			removed.append("%s/%s" % [ou, om])
			coh = AttackSequence.check_attached_unit_coherency(str(unit_id), units)
		if not removed.is_empty():
			removed_all.append({"unit_id": str(unit_id), "removed": removed})
	return {"diffs": diffs, "removed": removed_all}

## FightPhase._fight_pivot_cost_for_model (a phase method; same body).
func _fight_pivot_cost(unit: Dictionary, model: Dictionary) -> float:
	var fp = load("res://phases/FightPhase.gd").new()
	var v: float = fp._fight_pivot_cost_for_model(unit, model)
	fp.free()
	return v

# ─────────────────────────────────────────────── generated boards ──

var _gen_units: Dictionary = {}

func _m(x: float, y: float, base_mm := 32, extra := {}) -> Dictionary:
	var d := {"x": x, "y": y, "base_mm": base_mm}
	d.merge(extra, true)
	return d

func _unit(id: String, owner: int, models: Array, kw := ["INFANTRY"], flags := {}, extra := {}) -> Dictionary:
	var ms: Array = []
	var i := 0
	for m in models:
		i += 1
		var md := {"id": "m%d" % i, "alive": bool(m.get("alive", true)), "base_mm": m.get("base_mm", 32), "current_wounds": 1, "wounds": 1,
			"position": null if m.get("x") == null else {"x": float(m.x), "y": float(m.y)}, "rotation": float(m.get("rot", 0.0))}
		if m.has("base_type"):
			md["base_type"] = m.base_type
		if m.has("dims"):
			md["base_dimensions"] = m.dims
		if m.has("elevation"):
			md["elevation"] = float(m.elevation)
		if m.has("flying_stem"):
			md["flying_stem"] = m.flying_stem
		if m.has("keywords"):
			md["keywords"] = m.keywords
		ms.append(md)
	var u := {"id": id, "owner": owner, "status": 2, "flags": flags.duplicate(true), "models": ms,
		"meta": {"name": id, "keywords": kw, "stats": {"move": 6, "leadership": 7}, "abilities": []},
		"attached_to": null, "attachment_data": {"attached_characters": []}, "embarked_in": null}
	u.merge(extra, true)
	_gen_units[id] = u
	return u

func _board(objectives := [], feats := [], meta := {}) -> void:
	var st := {"meta": {"battle_round": 2, "active_player": 1, "phase": 10}, "board": {"size": {"width": 44, "height": 60}, "objectives": objectives, "terrain_features": feats}, "units": _gen_units}
	st.meta.merge(meta, true)
	_gs.state = st.duplicate(true)
	_tm.terrain_features = _gs._restore_terrain_types(feats)
	_steps.append({"op": "state", "state": st.duplicate(true)})
	_hooks_now = {}
	_probe_hooks()
	_gen_units = {}

## px for `inches` of edge gap between two circular bases of mm a and b.
func _gap_px(inches: float, a_mm: int, b_mm: int) -> float:
	return inches * 40.0 + _meas.base_radius_px(a_mm) + _meas.base_radius_px(b_mm)

const SHAPES := [
	{"base_mm": 25}, {"base_mm": 32}, {"base_mm": 40}, {"base_mm": 60},
	{"base_mm": 60, "base_type": "oval", "dims": {"length": 60, "width": 35}},
	{"base_mm": 90, "base_type": "oval", "dims": {"length": 90, "width": 52}},
	{"base_mm": 170, "base_type": "oval", "dims": {"length": 170, "width": 105}, "rot": 0.6},
	{"base_mm": 100, "base_type": "rectangular", "dims": {"length": 100, "width": 60}, "rot": 1.1},
]

func _shape_model(shape: Dictionary, x: float, y: float) -> Dictionary:
	var m := shape.duplicate(true)
	m["x"] = x
	m["y"] = y
	return m

func _run_generated() -> void:
	_gen_coherency()
	_gen_engagement()
	_gen_charge()
	_gen_moves()
	_gen_fight_order()
	_gen_battleshock()
	_gen_consolidation_surge_ingress()
	_gen_reactive()
	print("[MoveFightGoldens] generated: %d calls total" % _n_calls)

## 03.03 breakpoints: neighbour gap 2.0 +- d, envelope 9.0 +- d, attached units.
func _gen_coherency() -> void:
	for shape in SHAPES:
		for gap in [1.9, 2.0, 2.04, 2.05, 2.06, 2.1]:
			var a := _shape_model(shape, 400.0, 400.0)
			var b := _shape_model(shape, 400.0, 400.0)
			var lo := 0.0
			var hi := 2000.0
			for _k in 60:
				var mid := (lo + hi) / 2.0
				b["x"] = 400.0 + mid
				var dd: float = _meas.model_to_model_distance_px(_mk_model(a, 0), _mk_model(b, 1)) / 40.0
				if dd < gap:
					lo = mid
				else:
					hi = mid
			b["x"] = 400.0 + hi
			var c := _shape_model(shape, 400.0 + 2.0 * hi, 400.0)
			_unit("U1", 1, [a, b, c])
			_unit("E1", 2, [_m(1400, 2000)])
			_board()
			_call("check_unit_coherency", ["U1"], AttackSequence.check_unit_coherency(_gs.state.units.U1))
			_call("attached_coherency", ["U1"], AttackSequence.check_attached_unit_coherency("U1", _gs.state.units))
			_call("enforce_coherency", [], _enforce_coherency_dry(_gs.state.units))
	# 9" envelope: a line of five 25mm models, neighbours 1.5"-1.7" apart (end to end 8.95"-9.75")
	for g in [1.5, 1.52, 1.525, 1.53, 1.7]:
		var ms: Array = []
		var x := 300.0
		for i in 5:
			ms.append(_m(x, 600.0, 25))
			x += _gap_px(g, 25, 25)
		_unit("U1", 1, ms)
		_unit("E1", 2, [_m(1400, 2000)])
		_board()
		_call("check_unit_coherency", ["U1"], AttackSequence.check_unit_coherency(_gs.state.units.U1))
		_call("enforce_coherency", [], _enforce_coherency_dry(_gs.state.units))
	# attached: a squad model within 2" only of its leader; leader far off one end
	for lead_gap in [1.0, 2.0, 2.1, 6.0]:
		_unit("BG", 1, [_m(300, 900, 32), _m(300 + _gap_px(1.5, 32, 32), 900, 32), _m(300 + 2 * _gap_px(1.5, 32, 32), 900, 32), _m(300 + 3 * _gap_px(1.5, 32, 32) + 80, 900, 32)], ["INFANTRY"], {}, {"attachment_data": {"attached_characters": ["CH"]}})
		_unit("CH", 1, [_m(300 + 3 * _gap_px(1.5, 32, 32) + 80 - _gap_px(lead_gap, 40, 32), 980, 40)], ["INFANTRY", "CHARACTER"], {}, {"attached_to": "BG"})
		_unit("E1", 2, [_m(1400, 2000)])
		_board()
		for id in ["BG", "CH"]:
			_call("attached_coherency", [id], AttackSequence.check_attached_unit_coherency(id, _gs.state.units))
			_call("check_unit_coherency", [id], AttackSequence.check_unit_coherency(_gs.state.units[id]))
		_call("enforce_coherency", [], _enforce_coherency_dry(_gs.state.units))
	# group battle-shock (flag on a component only)
	for who in ["", "BG", "CH"]:
		var fl_bg := {"battle_shocked": true} if who == "BG" else {}
		var fl_ch := {"battle_shocked": true} if who == "CH" else {}
		_unit("BG", 1, [_m(300, 900)], ["INFANTRY"], fl_bg, {"attachment_data": {"attached_characters": ["CH"]}})
		_unit("CH", 1, [_m(360, 900)], ["INFANTRY", "CHARACTER"], fl_ch, {"attached_to": "BG"})
		_unit("E1", 2, [_m(1400, 2000)])
		_board()
		for id in ["BG", "CH", "E1"]:
			_call("group_battle_shocked", [id], AttackSequence.group_battle_shocked(id, _gs.state.units))

func _mk_model(m: Dictionary, i: int) -> Dictionary:
	var md := {"id": "m%d" % i, "base_mm": m.get("base_mm", 32), "position": Vector2(float(m.x), float(m.y)), "rotation": float(m.get("rot", 0.0))}
	if m.has("base_type"):
		md["base_type"] = m.base_type
	if m.has("dims"):
		md["base_dimensions"] = m.dims
	return md

## Engagement-range thresholds for every base shape: move-type eligibility,
## end conditions, fight eligibility, per-model melee eligibility.
func _gen_engagement() -> void:
	for shape in SHAPES:
		for gap in [0.0, 0.05, 0.1, 0.11, 1.99, 2.0, 2.01, 2.5, 3.0, 3.01, 5.0, 5.01]:
			var a := _shape_model(shape, 800.0, 1200.0)
			var e := _m(800.0, 1200.0, 40)
			var lo := 0.0
			var hi := 2000.0
			for _k in 60:
				var mid := (lo + hi) / 2.0
				e["y"] = 1200.0 + mid
				var dd: float = _meas.model_to_model_distance_px(_mk_model(a, 0), _mk_model(e, 1)) / 40.0
				if dd < gap:
					lo = mid
				else:
					hi = mid
			e["y"] = 1200.0 + hi
			var chain := _shape_model(shape, 800.0, 1200.0)
			chain["x"] = 800.0 - (_meas.base_radius_px(int(shape.base_mm)) * 2.0 + 2.0)
			var flags := {"effect_fight_range_3": true} if gap == 2.5 else {}
			_unit("A", 1, [a, chain], ["INFANTRY"], flags)
			_unit("E", 2, [e])
			_board()
			var st: Dictionary = _gs.state
			_call("available_for", ["A"], MoveTypes.available_for("A", st))
			for id in ["normal", "fall_back", "pile_in", "surge"]:
				_call("eligible", [id, "A"], MoveTypes.get_type(id).eligible("A", st))
			for id in ["normal", "advance", "fall_back", "pile_in"]:
				_call("after_moving_conditions", [id, "A", {}], MoveTypes.get_type(id).after_moving_conditions("A", st, {}))
			_call("is_eligible_to_fight", ["A"], _re.is_eligible_to_fight("A", st))
			_call("fight_targets", ["A"], _re.fight_targets_in_engagement("A", st))
			_call("melee_indices", ["A"], _re.get_eligible_melee_model_indices(st.units.A, st))
			_call("pile_in_targets", ["A", 5.0], MoveTypes.get_type("pile_in")._enemies_within("A", st, 5.0))
			_call("before_moving", ["pile_in", "A", {}, -1], MoveTypes.get_type("pile_in").before_moving("A", st, null, {}))
			_call("fight_pivot_cost", ["A", 0], _fight_pivot_cost(st.units.A, st.units.A.models[0]))
	# AIRCRAFT / FLY pairings
	for akw in [["INFANTRY"], ["AIRCRAFT", "FLY", "VEHICLE"], ["FLY", "INFANTRY"]]:
		for ekw in [["INFANTRY"], ["AIRCRAFT", "FLY", "VEHICLE"], ["FLY", "MONSTER"]]:
			_unit("A", 1, [_m(800, 1200, 40)], akw)
			_unit("E", 2, [_m(800, 1200 + _gap_px(1.0, 40, 60), 60)], ekw)
			_board()
			var st: Dictionary = _gs.state
			_call("is_eligible_to_fight", ["A"], _re.is_eligible_to_fight("A", st))
			_call("fight_targets", ["A"], _re.fight_targets_in_engagement("A", st))
			_call("can_unit_pile_in", ["A"], _re.can_unit_pile_in("A", st))
			_call("can_unit_consolidate", ["A"], _re.can_unit_consolidate("A", st))

## Charge: eligibility flags, 12" targets, rolls 2..12, validations at the
## 1"/2" thresholds, direction, close-distance obligation, terrain.
func _gen_charge() -> void:
	var flag_sets := [{}, {"advanced": true}, {"fell_back": true}, {"cannot_charge": true}, {"advanced": true, "cannot_charge": true, "effect_advance_and_charge": true},
		{"fell_back": true, "cannot_charge": true, "effect_fall_back_and_charge": true}, {"charged_this_turn": true}, {"turbo_boosted": true}, {"ork11e_grab_it_no_charge": true}]
	for fl in flag_sets:
		for status in [0, 2, 3, 4, 5]:
			_unit("C", 1, [_m(600, 1000, 32), _m(600 + _gap_px(1.0, 32, 32), 1000, 32)], ["INFANTRY"], fl, {"status": status})
			_unit("T", 2, [_m(600, 1000 + _gap_px(8.0, 32, 32), 32)])
			_board()
			_charge_queries("C")
	for dist_in in [1.9, 2.0, 2.01, 6.98, 7.0, 7.02, 7.03, 11.99, 12.0, 12.01, 12.02, 12.03]:
		for tkw in [["INFANTRY"], ["AIRCRAFT", "FLY"]]:
			for ckw in [["INFANTRY"], ["FLY", "INFANTRY"]]:
				_unit("C", 1, [_m(600, 1000, 32)], ckw)
				_unit("T", 2, [_m(600, 1000 + _gap_px(dist_in, 32, 40), 40)], tkw)
				_unit("T2", 2, [_m(600 + _gap_px(dist_in + 0.5, 32, 32), 1000, 32)])
				_board()
				_charge_queries("C")
				for s in 3:
					_seeded_before("charge", "C", {})
	# attached charger: the leader's models count (19.01)
	_unit("BG", 1, [_m(600, 1000)], ["INFANTRY"], {}, {"attachment_data": {"attached_characters": ["CH"]}})
	_unit("CH", 1, [_m(600, 1000 + _gap_px(1.0, 32, 40), 40)], ["INFANTRY", "CHARACTER"], {}, {"attached_to": "BG"})
	_unit("T", 2, [_m(600, 1000 + _gap_px(1.0, 32, 40) + _gap_px(11.9, 40, 32), 32)])
	_board()
	_charge_queries("BG")
	# validate_charge_paths: one-model and three-model chargers, Vector2 and Array paths
	for end_gap in [0.0, 1.0, 1.95, 2.0, 2.04, 2.06, 2.5]:
		for roll in [3, 6, 9]:
			var start := Vector2(600, 1000)
			var t_pos := Vector2(600, 1000 + _gap_px(5.0, 32, 32))
			var end_y: float = t_pos.y - _gap_px(end_gap, 32, 32)
			_unit("C", 1, [_m(start.x, start.y), _m(start.x + _gap_px(1.0, 32, 32), start.y), _m(start.x - _gap_px(1.0, 32, 32), start.y)])
			_unit("T", 2, [_m(t_pos.x, t_pos.y), _m(t_pos.x + 400, t_pos.y)])
			_unit("N", 2, [_m(start.x + _gap_px(1.0, 32, 32) + _gap_px(3.0, 32, 32), end_y)])
			_board()
			var st: Dictionary = _gs.state
			var p1 := {"m1": [Vector2(start.x, start.y), Vector2(start.x, end_y)]}
			var p_arr := {"m1": [[start.x, start.y], [start.x, end_y]]}
			var p3 := {"m1": p1.m1, "m2": [Vector2(start.x + _gap_px(1.0, 32, 32), start.y), Vector2(start.x + _gap_px(1.0, 32, 32), end_y - 10)],
				"m3": [Vector2(start.x - _gap_px(1.0, 32, 32), start.y), Vector2(start.x - _gap_px(1.0, 32, 32) - 30, start.y - 40)]}
			for paths in [p1, p_arr, p3]:
				_call("validate_charge_paths", ["C", ["T"], roll, paths], _re.validate_charge_paths("C", ["T"], roll, paths, st))
				_call("validate_charge_paths", ["C", ["T", "N"], roll, paths], _re.validate_charge_paths("C", ["T", "N"], roll, paths, st))
				_call("validate_base_to_base", ["C", paths, ["T"], roll], _re.validate_base_to_base_possible_rules("C", paths, ["T"], st, roll))
			_call("after_moving_conditions", ["charge", "C", {"charge_targets": ["T"]}], MoveTypes.get_type("charge").after_moving_conditions("C", st, {"charge_targets": ["T"]}))
	# terrain: a real 11e layout with tall ruins; paths across them
	_tm.load_terrain_layout("disruption_vs_disruption_1")
	var feats: Array = _tm.terrain_features.duplicate(true)
	var json_feats: Array = _plain(feats)
	var placed := 0
	for piece in feats:
		if placed >= 6:
			break
		var poly: PackedVector2Array = piece.get("polygon", PackedVector2Array())
		if poly.size() < 3:
			continue
		var c := Vector2.ZERO
		for p in poly:
			c += p
		c /= poly.size()
		placed += 1
		for kw in [["INFANTRY"], ["VEHICLE"], ["FLY", "MONSTER"]]:
			_unit("C", 1, [_m(c.x - 300, c.y, 32)], kw)
			_unit("T", 2, [_m(c.x + 300, c.y, 32)])
			_gen_units["C"]["status"] = 2
			_board([], json_feats)
			var st: Dictionary = _gs.state
			var paths := {"m1": [Vector2(c.x - 300, c.y), c, Vector2(c.x + 300 - _gap_px(1.0, 32, 32), c.y)]}
			for roll in [12, 16]:
				_call("validate_charge_paths", ["C", ["T"], roll, paths], _re.validate_charge_paths("C", ["T"], roll, paths, st))
			_call("validate_base_to_base", ["C", paths, ["T"], 12], _re.validate_base_to_base_possible_rules("C", paths, ["T"], st, 12))

## unit_move flags, pivots, advance / fall back / remain stationary.
func _gen_moves() -> void:
	var flag_sets := [{}, {"bionik_workshop_bonus": "move"}, {"effect_plus_move": 2}, {"ork11e_plus_move": 2}, {"effect_plus_move": 1, "ork11e_plus_move": 2, "bionik_workshop_bonus": "move"}]
	for fl in flag_sets:
		for mv in [5, 6, 10, 12]:
			var u := _unit("U", 1, [_m(600, 600)], ["INFANTRY"], fl)
			u.meta.stats["move"] = mv
			_unit("E", 2, [_m(1400, 2000)])
			_board()
			_call("unit_move", ["U"], _mp.get_unit_movement(_gs.state.units.U))
	var nostat := _unit("U", 1, [_m(600, 600)])
	nostat.meta.erase("stats")
	_unit("E", 2, [_m(1400, 2000)])
	_board()
	_call("unit_move", ["U"], _mp.get_unit_movement(_gs.state.units.U))
	# pivots
	for shape in SHAPES:
		for kw in [["INFANTRY"], ["VEHICLE"], ["VEHICLE", "AIRCRAFT"], ["MONSTER"]]:
			for stem in [false, true]:
				var m := _shape_model(shape, 600, 600)
				m["flying_stem"] = stem
				_unit("U", 1, [m], kw)
				_unit("E", 2, [_m(1400, 2000)])
				_board()
				var u: Dictionary = _gs.state.units.U
				_call("fight_pivot_cost", ["U", 0], _fight_pivot_cost(u, u.models[0]))
				var fp = load("res://phases/FightPhase.gd").new()
				for rots in [{}, {"0": 0.0}, {"0": 0.0005}, {"0": 0.5}, {"m1": 1.0}]:
					for key in ["0", "m1"]:
						_call("fight_effective_cap", ["U", 0, rots, key, 3.0], fp._fight_effective_move_cap(u, u.models[0], rots, key, 3.0))
				fp.free()
	# advance / fall back / remain stationary / normal effects + dice
	for kw in [["INFANTRY"], ["VEHICLE"], ["MONSTER"]]:
		for fl in [{}, {"battle_shocked": true}, {"effect_cut_em_down": true}, {"effect_cut_em_down_minus1": true}]:
			_unit("U", 1, [_m(600, 600), _m(600 + _gap_px(1.0, 32, 32), 600), _m(600, 600 + _gap_px(1.0, 32, 32), 32, {"alive": false})], kw, fl)
			_unit("E", 2, [_m(600, 600 - _gap_px(1.0, 32, 32))])
			_board()
			_call("select_mode", ["fall_back", "U", {}], MoveTypes.get_type("fall_back").select_mode("U", _gs.state, {}))
			for mode in ["ordered_retreat", "desperate_escape"]:
				for _s in 4:
					_seeded_before("fall_back", "U", {"mode": mode})
				_call("after_moving_effects", ["fall_back", "U", {"mode": mode}], MoveTypes.get_type("fall_back").after_moving_effects("U", {"mode": mode}))
			for _s in 4:
				_seeded_before("advance", "U", {})
			for id in ["normal", "advance", "remain_stationary", "ingress", "surge"]:
				_call("after_moving_effects", [id, "U", {}], MoveTypes.get_type(id).after_moving_effects("U", {}))
			for id in MOVE_TYPES:
				_call("max_distance", [id, "U", {"advance_roll": 4, "charge_roll": 7, "max_inches": 3.0}], MoveTypes.get_type(id).max_distance_inches(_gs.state.units.U, {"advance_roll": 4, "charge_roll": 7, "max_inches": 3.0}))
	for md in [{"mode": "NORMAL", "move_cap_inches": 6}, {"mode": "NORMAL", "move_cap_inches": 6, "is_reactive_move": true}, {"mode": "ADVANCE", "move_cap_inches": 9, "advance_roll": 3},
			{"mode": "ADVANCE", "move_cap_inches": 2, "advance_roll": 5}, {"mode": "FALL_BACK", "move_cap_inches": 5}, {"mode": "NORMAL", "move_cap_inches": -1}]:
		_call("drag_budget", [md], _re.movement_drag_budget(md))

## FightSequencer scripts: fights first (charged), remaining, attached units,
## passes, unselect, the return to step 1.
func _gen_fight_order() -> void:
	for variant in 6:
		# player 1: CH1 (charged) engaged with E1; U1 engaged with E2; FAR1 > 5" away but charged.
		_unit("C1", 1, [_m(600, 600)], ["INFANTRY"], {"charged_this_turn": true, "fights_first": true})
		_unit("U1", 1, [_m(1000, 600)])
		_unit("BG1", 1, [_m(600, 1400)], ["INFANTRY"], {}, {"attachment_data": {"attached_characters": ["LD1"]}})
		_unit("LD1", 1, [_m(600 + _gap_px(1.0, 32, 40), 1400, 40)], ["INFANTRY", "CHARACTER"], {"fights_first": true} if variant == 2 else {}, {"attached_to": "BG1"})
		if variant >= 3:
			_unit("FAR1", 1, [_m(1600, 2200)], ["INFANTRY"], {"charged_this_turn": true})
		_unit("E1", 2, [_m(600, 600 + _gap_px(1.0, 32, 32))])
		_unit("E2", 2, [_m(1000, 600 + _gap_px(1.5, 32, 32))], ["INFANTRY"], {"fights_first": true} if variant == 1 else {})
		_unit("E3", 2, [_m(600 + _gap_px(1.0, 32, 40) + _gap_px(0.5, 40, 32), 1400)])
		if variant == 4:
			_gen_units["E3"]["flags"]["fight_done_turn"] = "2:1"
		_board([], [], {"battle_round": 2, "active_player": 1})
		_sequencer_script(variant)

func _seq_state(s) -> Dictionary:
	return {"active_player": s.active_player, "picker": s.picker, "step": s.step, "fought": s.fought.duplicate(true),
		"engaged_at_step_start": s.engaged_at_step_start.duplicate(true), "passed": s.passed.duplicate(true)}

func _sequencer_script(variant: int) -> void:
	var st: Dictionary = _gs.state
	var s = FightSequencer.new()
	var ops: Array = []
	var res: Array = []
	var states: Array = []
	var rec := func(op: Dictionary, r):
		ops.append(op)
		res.append(r)
		states.append(_seq_state(s))
	s.begin(st, 1)
	rec.call({"op": "begin", "active_player": 1}, null)
	s.snapshot_step_start(st)
	rec.call({"op": "snapshot_step_start"}, null)
	for p in [1, 2]:
		rec.call({"op": "can_pass", "player": p}, s.can_pass(st, p))
	var guard := 0
	while guard < 20:
		guard += 1
		rec.call({"op": "peek_selection"}, s.peek_selection(st))
		var sel: Dictionary = s.next_selection(st)
		rec.call({"op": "next_selection"}, sel)
		if sel.done:
			break
		if variant == 3 and guard == 1:
			rec.call({"op": "pass_selection", "player": int(sel.player)}, s.pass_selection(st, int(sel.player)))
			continue
		var pick: String = str(sel.candidates[sel.candidates.size() - 1] if variant == 5 else sel.candidates[0])
		rec.call({"op": "select_to_fight", "unit_id": pick}, s.select_to_fight(pick, st))
		if variant == 5 and guard == 1:
			s.unselect_to_fight(pick, st)
			rec.call({"op": "unselect_to_fight", "unit_id": pick}, null)
			continue
		s.mark_fought(pick, st)
		rec.call({"op": "mark_fought", "unit_id": pick, "with_board": true}, null)
		s.after_fight_resolved(st)
		rec.call({"op": "after_fight_resolved"}, null)
		rec.call({"op": "has_eligible"}, s.has_eligible(st))
		rec.call({"op": "step_over"}, s.step_over(st))
	_call("sequencer", [ops], {"results": res, "states": states})

## Hazard / leadership rolls and the 08.03 test table.
func _gen_battleshock() -> void:
	for kw in [["INFANTRY"], ["VEHICLE"], ["MONSTER", "CHARACTER"]]:
		for mkw in [null, ["VEHICLE"]]:
			var m := _m(600, 600)
			if mkw != null:
				m["keywords"] = mkw
			_unit("U", 1, [m, _m(700, 600), _m(800, 600, 32, {"alive": false})], kw, {}, {})
			_gen_units["U"]["meta"]["stats"]["leadership"] = 6
			_unit("E", 2, [_m(1400, 2000)])
			_board()
			var u: Dictionary = _gs.state.units.U
			for count in [0, 1, 3, 6]:
				for mod in [-1, 0, 1]:
					_seed += 1
					var rng = _re.RNGService.new(_seed)
					_call("hazard_rolls", ["U", count, _seed, mod], AttackSequence.hazard_rolls(u, count, rng, mod))
			for ld in [null, 5, 7, 9]:
				var lu: Dictionary = u.duplicate(true)
				if ld == null:
					lu.meta.stats.erase("leadership")
				else:
					lu.meta.stats["leadership"] = ld
				for _s in 3:
					_seed += 1
					var rng = _re.RNGService.new(_seed)
					_call("leadership_roll", ["U", ld, _seed], AttackSequence.leadership_roll(lu, rng))
	for a in [false, true]:
		for b in [false, true]:
			for c in [false, true]:
				_call("battleshock_test_required", [a, b, c], AttackSequence.battleshock_test_required(a, b, c))
	for ok in [false, true]:
		_call("battleshock_outcome", [ok], AttackSequence.battleshock_outcome(ok))

## Consolidation modes and objective candidates; surge targets; ingress set-up.
func _gen_consolidation_surge_ingress() -> void:
	var objs := [{"id": "obj_a", "position": {"x": 800.0, "y": 1300.0}, "radius_mm": 40},
		{"id": "obj_b", "position": {"x": 1000.0, "y": 1300.0}, "radius_mm": 40}]
	for gap in [0.5, 2.0, 2.9, 3.0, 3.1, 4.0, 6.0]:
		for fl in [{"was_eligible_to_fight": true}, {}]:
			_unit("U", 1, [_m(900, 1300 - 16 - gap * 40.0 - 16), _m(900 + _gap_px(1.0, 32, 32), 1300 - 16 - gap * 40.0 - 16)], ["INFANTRY"], fl)
			_unit("E", 2, [_m(900, 1300 - 16 - gap * 40.0 - 16 - _gap_px(gap, 32, 32))])
			_board(objs)
			var st: Dictionary = _gs.state
			var tmpl = MoveTypes.get_type("consolidation")
			_call("eligible", ["consolidation", "U"], tmpl.eligible("U", st))
			_call("select_mode", ["consolidation", "U", {}], tmpl.select_mode("U", st, {}))
			_call("select_mode", ["consolidation", "U", {"any_mode": true, "chosen_mode": "objective"}], tmpl.select_mode("U", st, {"any_mode": true, "chosen_mode": "objective"}))
			_call("objective_candidates_scored", ["U"], tmpl.objective_candidates_scored("U", st))
			for ctx_in in [{}, {"mode": "objective", "chosen_objective": "obj_b"}, {"mode": "engaging", "chosen_targets": ["E", "X"]}]:
				var ctx: Dictionary = tmpl.before_moving("U", st, null, ctx_in)
				_call("before_moving", ["consolidation", "U", ctx_in, -1], ctx)
				for np in [{"x": 900.0, "y": 1260.0}, {"x": 900.0, "y": 1100.0}, {"x": 905.0, "y": 1300.0 - 16 - gap * 40.0 - 26}]:
					_call("model_move_allowed", ["consolidation", "U", 0, np, ctx], tmpl.model_move_allowed("U", st.units.U.models[0], np, st, ctx))
				_call("after_moving_conditions", ["consolidation", "U", ctx], tmpl.after_moving_conditions("U", st, ctx))
	# surge target selection
	for variant in 4:
		_unit("S", 1, [_m(600, 600)], ["FLY", "INFANTRY"] if variant == 1 else ["INFANTRY"], {"battle_shocked": true} if variant == 3 else {})
		_unit("AIR", 2, [_m(600, 700)], ["AIRCRAFT", "FLY", "VEHICLE"])
		_unit("BG", 2, [_m(900, 600)], ["INFANTRY"], {}, {"attachment_data": {"attached_characters": ["LD"]}})
		_unit("LD", 2, [_m(800, 600)], ["INFANTRY", "CHARACTER"], {}, {"attached_to": "BG"})
		_unit("RES", 2, [_m(610, 610)], ["INFANTRY"], {}, {"embarked_in": "X"} if variant == 2 else {})
		_board()
		var st: Dictionary = _gs.state
		var tmpl = MoveTypes.get_type("surge")
		_call("eligible", ["surge", "S"], tmpl.eligible("S", st))
		var bm: Dictionary = tmpl.before_moving("S", st, null, {})
		_call("before_moving", ["surge", "S", {}, -1], bm)
		_call("surge_target_group", [str(bm.surge_target)], SurgeMove.target_group_ids(str(bm.surge_target), st))
		_call("after_moving_conditions", ["surge", "S", bm], tmpl.after_moving_conditions("S", st, bm))
	# ingress set-up
	_unit("R", 1, [_m(0, 0), _m(0, 0)], ["INFANTRY"], {"in_reserves": true}, {"status": 7})
	_unit("E", 2, [_m(880, 1200)])
	_board()
	var st: Dictionary = _gs.state
	var ing = MoveTypes.get_type("ingress")
	_call("eligible", ["ingress", "R"], ing.eligible("R", st))
	_call("eligible", ["ingress", "E"], ing.eligible("E", st))
	var zone := PackedVector2Array([Vector2(0, 0), Vector2(1760, 0), Vector2(1760, 480), Vector2(0, 480)])
	for pos_set in [[Vector2(100, 1200), Vector2(100, 1250)], [Vector2(230, 1200)], [Vector2(240, 1200)], [Vector2(880, 1200 + 330)], [Vector2(880, 1200 + 360)], [Vector2(880, 100)], [Vector2(880, 470)]]:
		for rnd in [1, 3]:
			for ds in [false, true]:
				for with_models in [false, true]:
					var ctx := {"battle_round": rnd, "deep_strike": ds, "opponent_zone": zone}
					if with_models:
						ctx["models"] = [{"base_mm": 32}, {"base_mm": 32}]
					_call("ingress_validate", ["R", pos_set, ctx], ing.validate_setup("R", st, pos_set, ctx))

## ReactiveMove11e: validate + solve (GRAB IT to an objective; GOADED surge).
func _gen_reactive() -> void:
	var RM = load("res://scripts/rules/ReactiveMove11e.gd")
	var objs := [{"id": "obj_a", "position": {"x": 900.0, "y": 900.0}, "radius_mm": 40}]
	for dy in [100.0, 200.0, 300.0]:
		_unit("U", 1, [_m(900, 900 + dy + 100), _m(960, 900 + dy + 100), _m(930, 900 + dy + 150)])
		_unit("E", 2, [_m(1300, 900 + dy + 100)])
		_board(objs)
		var st: Dictionary = _gs.state
		var origin: Dictionary = RM.current_positions("U", st)
		_call("reactive_current_positions", ["U"], origin)
		for mx in [3.0, 6.0]:
			var opts := {"end_condition": "within_objective_range"}
			var sol: Dictionary = RM.solve("normal", "U", origin, mx, opts, st)
			_call("reactive_solve", ["normal", "U", origin, mx, opts], sol)
			var moved := {}
			for k in origin:
				moved[k] = origin[k] + Vector2(0, -mx * 40.0 + 5.0)
			_call("reactive_validate", ["normal", "U", origin, moved, mx, opts], RM.validate("normal", "U", origin, moved, mx, opts, st))
			var far := {}
			for k in origin:
				far[k] = origin[k] + Vector2(0, -mx * 40.0 - 20.0)
			_call("reactive_validate", ["normal", "U", origin, far, mx, opts], RM.validate("normal", "U", origin, far, mx, opts, st))
	for gap in [2.0, 4.0, 8.0]:
		_unit("U", 1, [_m(900, 1500), _m(960, 1500), _m(1020, 1500)])
		_unit("T", 2, [_m(960, 1500 - _gap_px(gap, 32, 40), 40), _m(1010, 1500 - _gap_px(gap, 32, 40) - 10, 40)])
		_unit("O", 2, [_m(1500, 1500)])
		_board()
		var st: Dictionary = _gs.state
		var origin: Dictionary = RM.current_positions("U", st)
		var tgt: String = RM.surge_target("U", st)
		_call("reactive_surge_target", ["U"], tgt)
		for mx in [3.0, 6.0]:
			var opts := {"surge_target": tgt}
			var sol: Dictionary = RM.solve("surge", "U", origin, mx, opts, st)
			_call("reactive_solve", ["surge", "U", origin, mx, opts], sol)
			if not sol.is_empty():
				var o2 := opts.duplicate()
				o2["reference"] = sol
				_call("reactive_validate", ["surge", "U", origin, origin, mx, o2], RM.validate("surge", "U", origin, origin, mx, o2, st))
				_call("reactive_validate", ["surge", "U", origin, sol, mx, o2], RM.validate("surge", "U", origin, sol, mx, o2, st))
				_call("reactive_position_diffs", [sol], RM.position_diffs(sol))
