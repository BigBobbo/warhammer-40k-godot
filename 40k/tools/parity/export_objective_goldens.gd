extends SceneTree

# Parity oracle for the web engine's mission core (checklist item 2.3,
# web/packages/engine/src/missions; test: test/objective-goldens.test.ts).
#
# Runs Godot's REAL MissionManager / SecondaryMissionManager (GameConstants.edition
# = 11) over many board states and records what they return:
#
#   cases (one per board state), each with these records:
#     objectives   per objective: 14.01 host-area ids, level of control per player
#                  (get_level_of_control), per-unit OC added (_unit_oc_in_range),
#                  per-model "in range" (_model_in_objective_range) and "within 3"
#                  (model_within_inches_of_objective) as strings ('1' / '0' / '-'
#                  for a dead or unplaced model; units with no '1' are omitted)
#     units        per unit: model_oc of every model (null when dead), peak OC,
#                  group-aware battle shock
#     nearest      find_nearest_controlled_objective per unit (non-empty only)
#     check_end    check_all_objectives(true) from the case state: control,
#                  contested, sticky locks, VIGILANCE ETERNAL flags left, the
#                  objective_control_changed signals, is_objective_contested /
#                  is_objective_secured per objective
#     check_mid    the same with check_all_objectives(false) (mid-phase refresh)
#     sticky_apply apply_sticky_objectives(1) and (2), each from the case state
#     zones        SecondaryMissionManager.gd:2864-3155 helpers
#     kills_turn   _kills_this_turn_11e(1/2)
#   Every record starts from the same case state (re-applied before each).
#
# Case sources:
#   bundle   every snapshot of the committed replay bundle
#            (web/packages/engine/test/fixtures/replay-bundle-asym-1001.json.gz);
#            the TS test reads the state from the bundle (input not repeated)
#   fixture  the 4 codex-free fixtures (tools/parity/fixtures/codexfree_*) as
#            loaded by SaveLoadManager; terrain_features recorded (Godot reloads
#            them from board.terrain_layout)
#   layout   every 11e terrain layout: objectives set up by
#            _setup_objectives_for_deployment, then a seeded scatter of the
#            codex-free armies' units (trimmed to what objective control reads)
#            with random flags, attachments, locks; input recorded inline
#   gen      hand-built boards: open-ground and terrain range thresholds
#            (bisected boundaries ± tiny offsets, every base type and rotation),
#            ties, secured / sticky / VIGILANCE ETERNAL locks, battle shock of
#            attached units, reserves, removed objectives; input inline
#   setup    _setup_objectives_for_deployment for every layout and for every
#            deployment type without a layout (DeploymentZoneData fallback)
#   ops      op sequences: kill tracking, 11e primary VP award with caps,
#            secure / lock / clear sticky
#
# Usage (from repo root; the godot shim provides xvfb):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_objective_goldens.gd -- \
#       --bundle=/abs/replay-bundle-asym-1001.json.gz --out=/abs/godot-objective-goldens.json [--require-clean]
#
# Pure tooling: no game code is changed, nothing is written into res://.

const FORMAT := "w40k-objective-goldens"
const FORMAT_VERSION := 1
const FIXTURES := [
	"codexfree_asym_2000_predeploy",
	"codexfree_asym_orks_custodes_2000_predeploy",
	"codexfree_mirror_custodes_2000_predeploy",
	"codexfree_mirror_orks_2000_predeploy",
]
const CTRL_IN := 3.78740157

var _out_path := ""
var _bundle_path := ""
var _require_clean := false
var _frames := 0
var _done := false

# Loaded at run time (their scripts reference autoloads, which do not exist
# yet when this SceneTree script is first compiled).
var _dzd
var _atk
const FLAG_PLUS_OC := "effect_plus_oc"  # EffectPrimitivesData.FLAG_PLUS_OC
var meas
var gs
var mm
var tm
var smm
var _changed: Array = []
var _vp_signals: Array = []

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--bundle="):
			_bundle_path = s.split("=", true, 1)[1]
		elif s == "--require-clean":
			_require_clean = true
	if _out_path == "":
		_out_path = "user://parity/godot-objective-goldens.json"
	print("[ObjectiveGoldens] out=%s bundle=%s" % [_out_path, _bundle_path])

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

# ---------------------------------------------------------------------------- run

func _run() -> int:
	var commit := _git_commit()
	if _require_clean and commit.ends_with("-dirty"):
		push_error("[ObjectiveGoldens] 40k/ has local changes (%s); refusing (--require-clean)" % commit)
		return 3
	_dzd = load("res://scripts/data/DeploymentZoneData.gd")
	_atk = load("res://scripts/rules/AttackSequence.gd")
	meas = root.get_node("Measurement")
	gs = root.get_node("GameState")
	mm = root.get_node("MissionManager")
	tm = root.get_node("TerrainManager")
	smm = root.get_node("SecondaryMissionManager")
	GameConstants.edition = 11
	mm.control_cache_enabled = false
	mm.objective_control_changed.connect(func(oid, c, old): _changed.append([str(oid), int(c), int(old)]))
	mm.victory_points_scored.connect(func(p, pts, reason): _vp_signals.append([int(p), int(pts), str(reason)]))

	var cases: Array = []
	var t0 := Time.get_ticks_msec()

	# bundle snapshots
	if _bundle_path != "":
		var bundle = _read_gz_json(_bundle_path)
		if not bundle is Dictionary:
			push_error("[ObjectiveGoldens] cannot read bundle %s" % _bundle_path)
			return 2
		var snaps: Dictionary = bundle.get("snapshots", {})
		var keys: Array = snaps.keys()
		keys.sort_custom(func(a, b): return int(a) < int(b))
		var srcs: Array = [["initial", bundle.get("initial_snapshot", {})]]
		for k in keys:
			srcs.append([str(k), snaps[k]])
		srcs.append(["final", bundle.get("final_snapshot", {})])
		for s in srcs:
			var st: Dictionary = s[1]
			if st.is_empty():
				continue
			var feats = gs._restore_terrain_types(st.get("board", {}).get("terrain_features", []))
			var c := _case("bundle." + str(s[0]), st, feats)
			c["source"] = {"bundle": str(s[0])}
			cases.append(c)
		print("[ObjectiveGoldens] bundle: %d cases (%d ms)" % [cases.size(), Time.get_ticks_msec() - t0])

	# codex-free fixtures (as loaded) + their units scattered over every layout
	var pools: Dictionary = {}
	var slm = root.get_node("SaveLoadManager")
	for fx in FIXTURES:
		var path := "res://tools/parity/fixtures/%s.w40ksave" % fx
		if not slm._load_game_from_path(path):
			push_error("[ObjectiveGoldens] cannot load %s" % path)
			return 2
		var st: Dictionary = gs.state.duplicate(true)
		var feats: Array = tm.terrain_features.duplicate(true)
		var c := _case("fixture." + fx, st, feats)
		c["source"] = {"fixture": fx}
		c["terrain_features"] = feats
		cases.append(c)
		pools[fx] = {"units": _trim_units(st.get("units", {})), "factions": st.get("factions", {}).duplicate(true)}

	var setups: Array = []
	var layout_ids: Array = tm.get_all_layout_ids()
	var li := 0
	for lid in layout_ids:
		var dts: Array = tm.get_recommended_deployments(lid)
		var dt := str(dts[0]) if not dts.is_empty() else "hammer_anvil"
		var fx: String = FIXTURES[li % FIXTURES.size()]
		li += 1
		var built := _layout_state(str(lid), dt, pools[fx], hash([str(lid), "objective-goldens"]))
		setups.append({"id": "layout." + str(lid), "layout": str(lid), "deployment_type": dt, "objectives": built.objectives})
		var c := _case("layout." + str(lid), built.state, built.feats)
		c["source"] = {"inline": true}
		c["input"] = built.state
		cases.append(c)
	print("[ObjectiveGoldens] layouts: %d (%d ms)" % [layout_ids.size(), Time.get_ticks_msec() - t0])

	# deployment-data fallback objectives
	for dt in ["hammer_anvil", "dawn_of_war", "search_and_destroy", "sweeping_engagement", "crucible_of_battle", "tipping_point", "no_such_type"]:
		tm.terrain_features = []
		tm.layout_objectives = []
		gs.state = {"meta": {"deployment_type": dt}, "board": {"size": {"width": 44, "height": 60}}, "units": {}}
		mm._setup_objectives_for_deployment(dt)
		setups.append({"id": "deployment." + dt, "layout": "", "deployment_type": dt, "objectives": gs.state.board.objectives.duplicate(true)})

	# hand-built boards
	for g in _generated_boards():
		var c := _case("gen." + str(g.id), g.state, g.feats)
		c["source"] = {"inline": true}
		c["input"] = g.state
		c["terrain_features"] = g.feats
		cases.append(c)

	var ops := {"kills": _ops_kills(), "vp": _ops_vp(), "sticky": _ops_sticky()}

	var doc := {
		"format": FORMAT,
		"version": FORMAT_VERSION,
		"godot_version": Engine.get_version_info().get("string", ""),
		"git_commit": commit,
		"edition": 11,
		"control_radius_inches": CTRL_IN,
		"notes": "Every case record starts from the case state. mission_manager.objective_contested_state starts empty (Godot does not save it). layout/gen inputs are inline; bundle/fixture inputs are read by the test from the bundle / .w40ksave (fixture terrain_features = what TerrainManager reloaded).",
		"cases": cases,
		"setups": setups,
		"ops": ops,
		"stats": {"cases": cases.size(), "setups": setups.size(), "elapsed_ms": Time.get_ticks_msec() - t0},
	}
	var out := PackedStringArray()
	_json(doc, out)
	var text := "".join(out) + "\n"
	var abs_out := ProjectSettings.globalize_path(_out_path) if _out_path.begins_with("user://") or _out_path.begins_with("res://") else _out_path
	DirAccess.make_dir_recursive_absolute(abs_out.get_base_dir())
	var f := FileAccess.open(abs_out, FileAccess.WRITE)
	if f == null:
		push_error("[ObjectiveGoldens] cannot write %s" % abs_out)
		return 2
	f.store_string(text)
	f.close()
	print("[ObjectiveGoldens] wrote %s (%d bytes): cases=%d setups=%d in %d ms" % [abs_out, text.length(), cases.size(), setups.size(), Time.get_ticks_msec() - t0])
	return 0

# ------------------------------------------------------------------- one case

## Put `src` (with `feats` as TerrainManager.terrain_features) into GameState and
## MissionManager, fresh (deep copies), exactly as the TS test reads it.
func _setup(src: Dictionary, feats: Array) -> void:
	var st: Dictionary = src.duplicate(true)
	if not st.has("board"):
		st["board"] = {}
	# The golden writer sorts dictionary keys, so a reader iterates units in
	# sorted order: make Godot iterate them in that same order.
	var sorted_units := {}
	var ukeys: Array = st.get("units", {}).keys()
	ukeys.sort()
	for k in ukeys:
		sorted_units[k] = st.units[k]
	st["units"] = sorted_units
	st.board["terrain_features"] = feats.duplicate(true)
	gs.state = st
	tm.terrain_features = feats.duplicate(true)
	var dump = st.get("mission_manager", {})
	mm.load_state((dump if dump is Dictionary else {}).duplicate(true))
	mm.objective_contested_state = {}
	mm.invalidate_control_cache()
	_changed.clear()

func _case(id: String, src: Dictionary, feats: Array) -> Dictionary:
	var c := {"id": id}
	_setup(src, feats)
	c["objectives"] = _rec_objectives()
	c["units"] = _rec_units()
	c["nearest"] = _rec_nearest()
	c["zones"] = _rec_zones()
	c["kills_turn"] = {"1": mm._kills_this_turn_11e(1), "2": mm._kills_this_turn_11e(2)}
	_setup(src, feats)
	c["check_end"] = _rec_check(true)
	_setup(src, feats)
	c["check_mid"] = _rec_check(false)
	var sa := {}
	for p in [1, 2]:
		_setup(src, feats)
		mm.apply_sticky_objectives(p)
		sa[str(p)] = mm._sticky_objectives.duplicate(true)
	c["sticky_apply"] = sa
	return c

func _rec_objectives() -> Dictionary:
	var units: Dictionary = gs.state.get("units", {})
	var out := {}
	for obj in gs.state.get("board", {}).get("objectives", []):
		var oid := str(obj.get("id", ""))
		var hosts: Array = mm._objective_host_areas_for_edition(obj)
		var host_ids: Array = []
		for h in hosts:
			host_ids.append(str(h.get("id", "")))
		var loc: Dictionary = mm.get_level_of_control(obj, units)
		var uoc := {}
		var inr := {}
		var w3 := {}
		for uid in units:
			var u: Dictionary = units[uid]
			var v: int = mm._unit_oc_in_range(str(uid), u, obj, hosts, units, false)
			if v != 0:
				uoc[str(uid)] = v
			var s1 := ""
			var s2 := ""
			for m in u.get("models", []):
				if not m.get("alive", true) or m.get("position") == null:
					s1 += "-"
					s2 += "-"
					continue
				s1 += "1" if mm._model_in_objective_range(m, obj, hosts) else "0"
				s2 += "1" if mm.model_within_inches_of_objective(m, obj, 3.0) else "0"
			if "1" in s1:
				inr[str(uid)] = s1
			if "1" in s2:
				w3[str(uid)] = s2
		out[oid] = {"hosts": host_ids, "loc": {"1": int(loc[1]), "2": int(loc[2])}, "unit_oc": uoc, "in_range": inr, "within3": w3}
	return out

func _rec_units() -> Dictionary:
	var units: Dictionary = gs.state.get("units", {})
	var out := {}
	for uid in units:
		var u: Dictionary = units[uid]
		var per: Array = []
		for m in u.get("models", []):
			per.append(mm.model_oc(u, m) if m.get("alive", true) else null)
		out[str(uid)] = {"model_oc": per, "peak": mm._unit_peak_model_oc(u), "shocked": _atk.group_battle_shocked(str(uid), units)}
	return out

func _rec_nearest() -> Dictionary:
	var out := {}
	for uid in gs.state.get("units", {}):
		var n: String = mm.find_nearest_controlled_objective(str(uid))
		if n != "":
			out[str(uid)] = n
	return out

func _rec_check(phase_end: bool) -> Dictionary:
	_changed.clear()
	mm.check_all_objectives(phase_end)
	var ve := {}
	for uid in gs.state.get("units", {}):
		var fl = gs.state.units[uid].get("flags", {})
		if fl is Dictionary and fl.has("effect_sticky_objective_control"):
			ve[str(uid)] = fl["effect_sticky_objective_control"]
	var per := {}
	for obj in gs.state.get("board", {}).get("objectives", []):
		var oid := str(obj.get("id", ""))
		per[oid] = {"contested": mm.is_objective_contested(oid), "secured": mm.is_objective_secured(oid)}
	return {
		"control": mm.objective_control_state.duplicate(true),
		"contested": mm.objective_contested_state.duplicate(true),
		"sticky": mm._sticky_objectives.duplicate(true),
		"ve_flags": ve,
		"changed": _changed.duplicate(true),
		"per_objective": per,
	}

func _rec_zones() -> Dictionary:
	var units: Dictionary = gs.state.get("units", {})
	var out := {}
	var polys := {}
	for p in [1, 2]:
		var arr: Array = []
		for v in smm._get_deployment_zone_polygon(p):
			arr.append([v.x, v.y])
		polys[str(p)] = arr
	out["zone_poly"] = polys
	var center := Vector2(880, 1200)
	var lists := {"wholly_own": [], "wholly_enemy": [], "excluded": [], "excluded_mv_bs": [], "has_excl_kw": [], "rect_q1": [], "far_6": [], "within_6": []}
	for uid in units:
		var u: Dictionary = units[uid]
		var own := int(u.get("owner", 0))
		var enemy := 2 if own == 1 else 1
		if smm._is_unit_wholly_in_zone(u, smm._get_deployment_zone_polygon(own)):
			lists.wholly_own.append(str(uid))
		if smm._is_unit_wholly_in_zone(u, smm._get_deployment_zone_polygon(enemy)):
			lists.wholly_enemy.append(str(uid))
		if smm._is_unit_excluded(u, []):
			lists.excluded.append(str(uid))
		if smm._is_unit_excluded(u, ["MONSTER", "VEHICLE", "Battle-shocked"]):
			lists.excluded_mv_bs.append(str(uid))
		if smm._unit_has_excluded_keyword(u, ["CHARACTER", "Battle-shocked"]):
			lists.has_excl_kw.append(str(uid))
		if smm._is_unit_wholly_in_rect(u, Vector2(0, 0), Vector2(880, 1200)):
			lists.rect_q1.append(str(uid))
		if smm._is_unit_far_from_point(u, center, 240.0):
			lists.far_6.append(str(uid))
		if smm._has_model_within_range(u, center, 240.0):
			lists.within_6.append(str(uid))
	out["lists"] = lists
	var per := {}
	for p in [1, 2]:
		per[str(p)] = {
			"nml": smm._count_units_wholly_in_nml(p),
			"nml_bs": smm._count_units_wholly_in_nml(p, ["Battle-shocked"]),
			"infantry13": smm._has_enemy_infantry_13_plus(p),
			"wounds3": smm._has_enemy_model_with_wounds(p, 3),
			"wounds10": smm._has_enemy_model_with_wounds(p, 10),
			"models5": smm._has_enemy_unit_with_models(p, 5),
			"models10": smm._has_enemy_unit_with_models(p, 10),
			"monster_vehicle": smm._has_enemy_monster_or_vehicle(p),
			"on_battlefield": smm._count_player_units_on_battlefield(p),
			"opponent_units": smm._get_opponent_units_on_battlefield(p),
		}
	out["per_player"] = per
	var nml: Array = []
	for o in smm._get_no_mans_land_objectives():
		nml.append(str(o.get("id", "")))
	out["nml_objectives"] = nml
	return out

# --------------------------------------------------------------- input builders

## Units trimmed to what objective control / the zone helpers read.
func _trim_units(units: Dictionary) -> Dictionary:
	var out := {}
	for uid in units:
		var u: Dictionary = units[uid]
		var meta: Dictionary = u.get("meta", {})
		var stats: Dictionary = meta.get("stats", {})
		var profiles := {}
		for pk in meta.get("model_profiles", {}):
			var pr: Dictionary = meta.model_profiles[pk]
			var so := {}
			if pr.get("stats_override", {}).has("objective_control"):
				so["objective_control"] = pr.stats_override.objective_control
			profiles[pk] = {"stats_override": so}
		var abil: Array = []
		for a in meta.get("abilities", []):
			abil.append(a.get("name", "") if a is Dictionary else str(a))
		var models: Array = []
		for m in u.get("models", []):
			var mm2 := {}
			for k in ["id", "alive", "base_mm", "base_type", "base_dimensions", "rotation", "position", "model_type", "wounds"]:
				if m.has(k):
					mm2[k] = m[k]
			models.append(mm2)
		var nu := {
			"id": u.get("id", uid), "owner": u.get("owner", 0), "status": u.get("status", 0),
			"flags": {}, "attached_to": null, "attachment_data": {"attached_characters": []},
			"meta": {"name": meta.get("name", ""), "keywords": meta.get("keywords", []).duplicate(),
				"stats": {"objective_control": stats.get("objective_control", 0)}, "abilities": abil},
			"models": models,
		}
		if not profiles.is_empty():
			nu.meta["model_profiles"] = profiles
		out[str(uid)] = nu
	return out

func _layout_state(lid: String, dt: String, pool: Dictionary, seed_v: int) -> Dictionary:
	var rng := RandomNumberGenerator.new()
	rng.seed = seed_v
	tm.load_terrain_layout(lid)
	var feats: Array = tm.terrain_features.duplicate(true)
	gs.state = {
		"meta": {"battle_round": 2 + rng.randi_range(0, 3), "active_player": rng.randi_range(1, 2), "phase": 7, "deployment_type": dt},
		"board": {"size": {"width": 44, "height": 60}, "deployment_zones": _dzd.get_zones(dt), "terrain_layout": lid, "terrain_features": feats},
		"units": {}, "players": {"1": {"cp": 0, "vp": 0}, "2": {"cp": 0, "vp": 0}},
		"factions": pool.factions.duplicate(true),
	}
	mm._setup_objectives_for_deployment(dt)
	var objectives: Array = gs.state.board.objectives.duplicate(true)
	var units: Dictionary = pool.units.duplicate(true)
	var uids: Array = units.keys()
	for uid in uids:
		var u: Dictionary = units[uid]
		var roll := rng.randf()
		if roll < 0.08:
			u["status"] = 0
			for m in u.models:
				m["position"] = null
			continue
		u["status"] = 7 if roll < 0.14 else 2
		var obj: Dictionary = objectives[rng.randi_range(0, objectives.size() - 1)]
		var op: Vector2 = obj.position
		var ang := rng.randf() * TAU
		var d := rng.randf_range(0.0, 9.0) * 40.0
		var anchor := op + Vector2(cos(ang), sin(ang)) * d
		var n: int = u.models.size()
		var cols := maxi(1, int(ceil(sqrt(float(n)))))
		var step := rng.randf_range(1.0, 1.8) * 40.0
		for i in range(n):
			var m: Dictionary = u.models[i]
			var px := anchor.x + float(i % cols) * step + rng.randf_range(-6.0, 6.0)
			var py := anchor.y + float(i / cols) * step + rng.randf_range(-6.0, 6.0)
			m["position"] = {"x": px, "y": py}
			if m.get("base_type", "circular") != "circular":
				m["rotation"] = rng.randf_range(0.0, TAU)
			if rng.randf() < 0.1:
				m["alive"] = false
		if rng.randf() < 0.12:
			u.flags["battle_shocked"] = true
		if rng.randf() < 0.05:
			u.flags["effect_oc_override"] = rng.randi_range(3, 5)
		if rng.randf() < 0.06:
			u.flags[FLAG_PLUS_OC] = 1
		if rng.randf() < 0.06:
			u.flags["effect_sticky_objective_control"] = str(objectives[rng.randi_range(0, objectives.size() - 1)].id)
		if rng.randf() < 0.1:
			u.meta.abilities.append("Objective Secured")
	# attach some CHARACTERs to a same-owner bodyguard (some by back-pointer only)
	for uid in uids:
		var u: Dictionary = units[uid]
		if not "CHARACTER" in u.meta.keywords or rng.randf() < 0.4:
			continue
		var cands: Array = []
		for o in uids:
			if o != uid and int(units[o].owner) == int(u.owner) and not "CHARACTER" in units[o].meta.keywords and units[o].attachment_data.attached_characters.is_empty():
				cands.append(o)
		if cands.is_empty():
			continue
		var bg: String = cands[rng.randi_range(0, cands.size() - 1)]
		var mode := rng.randi_range(0, 2)
		if mode != 1:
			u["attached_to"] = bg
		if mode != 0:
			units[bg].attachment_data.attached_characters.append(str(uid))
	var control := {}
	for o in objectives:
		control[str(o.id)] = rng.randi_range(0, 2)
	var sticky := {}
	for o in objectives:
		var r := rng.randf()
		if r < 0.15:
			sticky[str(o.id)] = {"player": rng.randi_range(1, 2), "source_unit_id": ""}
		elif r < 0.3:
			sticky[str(o.id)] = {"player": rng.randi_range(1, 2), "source_unit_id": str(uids[rng.randi_range(0, uids.size() - 1)])}
	var removed: Array = []
	if rng.randf() < 0.25:
		removed.append(str(objectives[rng.randi_range(0, objectives.size() - 1)].id))
	var kpr := {}
	var br := str(gs.state.meta.battle_round)
	kpr[br] = {"1": rng.randi_range(0, 3), "2": rng.randi_range(0, 3)}
	var st: Dictionary = gs.state.duplicate(true)
	st.erase("board")
	st["board"] = {"size": {"width": 44, "height": 60}, "deployment_zones": _dzd.get_zones(dt), "terrain_layout": lid, "objectives": objectives}
	st["units"] = units
	st["mission_manager"] = {"objective_control_state": control, "sticky_objectives": sticky, "removed_objectives": removed,
		"kills_per_round": kpr, "kills_this_round": {"1": rng.randi_range(0, 4), "2": rng.randi_range(0, 4)}}
	return {"state": st, "feats": feats, "objectives": objectives}

func _unit(id: String, owner: int, oc: int, positions: Array, extra: Dictionary = {}) -> Dictionary:
	var models: Array = []
	for i in range(positions.size()):
		var m := {"id": "%s_m%d" % [id.to_lower(), i + 1], "alive": true, "base_mm": 32, "base_type": "circular", "position": {"x": positions[i].x, "y": positions[i].y}}
		for k in extra:
			m[k] = extra[k]
		models.append(m)
	return {"id": id, "owner": owner, "status": 2, "flags": {}, "attached_to": null,
		"attachment_data": {"attached_characters": []},
		"meta": {"name": id, "keywords": ["INFANTRY"], "stats": {"objective_control": oc}, "abilities": []},
		"models": models}

func _row(x: float, y: float, n: int, step: float = 24.0) -> Array:
	var out: Array = []
	for i in range(n):
		out.append(Vector2(x + i * step, y))
	return out

func _base_state(objectives: Array, units: Dictionary, mmd: Dictionary = {}) -> Dictionary:
	return {"meta": {"battle_round": 2, "active_player": 1, "phase": 7, "deployment_type": "hammer_anvil"},
		"board": {"size": {"width": 44, "height": 60}, "objectives": objectives, "deployment_zones": _dzd.get_zones("hammer_anvil")},
		"units": units, "players": {"1": {"cp": 0, "vp": 0}, "2": {"cp": 0, "vp": 0}},
		"factions": {"1": {"name": "Test A"}, "2": {"name": "Test B"}},
		"mission_manager": mmd}

## Bisect the distance t along `dir` from `origin` where `pred(t)` flips from true to false.
func _bisect(pred: Callable, lo: float, hi: float) -> float:
	for i in range(80):
		var mid := (lo + hi) * 0.5
		if pred.call(mid):
			lo = mid
		else:
			hi = mid
	return lo

const BASES := [
	{"base_type": "circular", "base_mm": 25}, {"base_type": "circular", "base_mm": 32}, {"base_type": "circular", "base_mm": 40},
	{"base_type": "circular", "base_mm": 50}, {"base_type": "circular", "base_mm": 60}, {"base_type": "circular", "base_mm": 100},
	{"base_type": "circular", "base_mm": 130}, {"base_type": "circular", "base_mm": 28.5},
	{"base_type": "oval", "base_mm": 75, "base_dimensions": {"length": 75, "width": 42}},
	{"base_type": "oval", "base_mm": 90, "base_dimensions": {"length": 90, "width": 52}},
	{"base_type": "oval", "base_mm": 105, "base_dimensions": {"length": 105, "width": 70}},
	{"base_type": "oval", "base_mm": 170, "base_dimensions": {"length": 170, "width": 109}},
	{"base_type": "oval", "base_mm": 60},
	{"base_type": "rectangular", "base_mm": 100, "base_dimensions": {"length": 100, "width": 60}},
	{"base_type": "rectangular", "base_mm": 60, "base_dimensions": {"length": 60, "width": 35}},
]
const ROTS := [0.0, 0.7, 1.5707963267948966, 2.4]
const DIRS := [0.0, 0.5, 1.2, 2.0, 3.3, 4.7]
const DELTAS := [-0.01, -0.0001, 0.0, 0.0001, 0.01]

func _generated_boards() -> Array:
	var out: Array = []
	# G1 open-ground thresholds
	var obj_pos := Vector2(880, 1200)
	var marker := {"id": "OBJ_M", "position": obj_pos, "zone": "no_mans_land"}
	var ctrl_px: float = meas.inches_to_px(CTRL_IN)
	var units := {}
	var ui := 0
	for b in BASES:
		var rots: Array = [0.0] if b.base_type == "circular" else ROTS
		for rot in rots:
			var positions: Array = []
			for da in DIRS:
				var dir := Vector2(cos(da), sin(da))
				var proto: Dictionary = b.duplicate(true)
				proto["rotation"] = rot
				var pred := func(t: float) -> bool:
					var m: Dictionary = proto.duplicate(true)
					var p := obj_pos + dir * t
					m["position"] = {"x": p.x, "y": p.y}
					return meas.model_edge_to_point_distance_px(m, obj_pos) <= ctrl_px
				var tstar := _bisect(pred, 0.0, ctrl_px + 400.0)
				for dl in DELTAS:
					positions.append({"x": obj_pos.x + cos(da) * (tstar + dl), "y": obj_pos.y + sin(da) * (tstar + dl)})
			var uid := "TH_%02d" % ui
			var u := _unit(uid, 1 + (ui % 2), 1, [])
			for i in range(positions.size()):
				var m: Dictionary = b.duplicate(true)
				m["id"] = "%s_m%d" % [uid.to_lower(), i + 1]
				m["alive"] = true
				m["rotation"] = rot
				m["position"] = positions[i]
				u.models.append(m)
			units[uid] = u
			ui += 1
	out.append({"id": "open_thresholds", "state": _base_state([marker], units, {"objective_control_state": {"OBJ_M": 0}}), "feats": []})

	# G2 terrain thresholds: an area host via source_pieces, a polygon host found by area_at,
	# and a source_pieces entry that is not an area (falls back to area_at)
	var area_a := {"id": "AREA_A", "piece_class": "area", "type": "ruins", "height_category": "tall",
		"polygon": PackedVector2Array([Vector2(600, 300), Vector2(1100, 300), Vector2(1100, 500), Vector2(600, 500)])}
	var poly_b := {"id": "POLY_B", "type": "ruins", "height_category": "tall",
		"polygon": PackedVector2Array([Vector2(300, 1500), Vector2(520, 1440), Vector2(610, 1650), Vector2(420, 1820), Vector2(260, 1700)])}
	var feat_c := {"id": "FEAT_C", "piece_class": "feature", "type": "ruins", "height_category": "tall",
		"polygon": PackedVector2Array([Vector2(1300, 2000), Vector2(1500, 2000), Vector2(1500, 2200), Vector2(1300, 2200)])}
	var feats := [area_a, poly_b, feat_c]
	var objs := [
		{"id": "OBJ_A", "position": Vector2(620, 400), "zone": "no_mans_land", "source_pieces": ["AREA_A"]},
		{"id": "OBJ_B", "position": Vector2(430, 1620), "zone": "no_mans_land"},
		{"id": "OBJ_C", "position": Vector2(1400, 2100), "zone": "player2", "source_pieces": ["FEAT_C"]},
		{"id": "OBJ_D", "position": Vector2(1600, 600), "zone": "player1", "source_pieces": ["MISSING"]},
	]
	units = {}
	ui = 0
	var probes := [
		[area_a.polygon, [Vector2(850, 300), Vector2(1100, 400), Vector2(850, 500), Vector2(600, 400), Vector2(1100, 300), Vector2(600, 500)]],
		[poly_b.polygon, [Vector2(410, 1470), Vector2(565, 1545), Vector2(515, 1735), Vector2(340, 1760), Vector2(280, 1600), Vector2(520, 1440)]],
		[feat_c.polygon, [Vector2(1400, 2000), Vector2(1500, 2100), Vector2(1300, 2200)]],
	]
	for b in [BASES[1], BASES[3], BASES[9], BASES[13]]:
		for rot in [0.0, 0.9]:
			var positions: Array = []
			for pr in probes:
				var poly: PackedVector2Array = pr[0]
				var cen := Vector2.ZERO
				for v in poly:
					cen += v
				cen /= poly.size()
				for ep in pr[1]:
					var dir: Vector2 = (ep - cen).normalized()
					var proto: Dictionary = b.duplicate(true)
					proto["rotation"] = rot
					var pred := func(t: float) -> bool:
						var m: Dictionary = proto.duplicate(true)
						var p: Vector2 = ep + dir * t
						m["position"] = {"x": p.x, "y": p.y}
						return meas.model_overlaps_polygon(m, poly)
					var tstar := _bisect(pred, 0.0, 300.0)
					for dl in DELTAS:
						positions.append({"x": ep.x + dir.x * (tstar + dl), "y": ep.y + dir.y * (tstar + dl)})
			var uid := "TA_%02d" % ui
			var u := _unit(uid, 1 + (ui % 2), 2, [])
			for i in range(positions.size()):
				var m: Dictionary = b.duplicate(true)
				m["id"] = "%s_m%d" % [uid.to_lower(), i + 1]
				m["alive"] = true
				m["rotation"] = rot
				m["position"] = positions[i]
				u.models.append(m)
			units[uid] = u
			ui += 1
	out.append({"id": "terrain_thresholds", "state": _base_state(objs, units, {}), "feats": feats})

	# G3 ties, locks, VIGILANCE ETERNAL, removed objectives (open ground, objectives 400 px apart)
	var o := func(i: int) -> Vector2: return Vector2(200 + 400 * (i % 4), 400 + 500 * (i / 4))
	var lobjs: Array = []
	for i in range(10):
		lobjs.append({"id": "L%d" % i, "position": o.call(i), "zone": "no_mans_land"})
	units = {}
	# L0 tie 2-2; L1 P2 ahead 3-1; L2 nobody; L3 nobody; L4 nobody; L5 P1 ahead 2-0;
	# L6 nobody; L7 nobody; L8 tie 1-1 (removed); L9 P1 ahead (burned)
	units["A0"] = _unit("A0", 1, 2, [o.call(0)])
	units["B0"] = _unit("B0", 2, 1, [o.call(0) + Vector2(30, 0), o.call(0) + Vector2(-30, 0)])
	units["A1"] = _unit("A1", 1, 1, [o.call(1)])
	units["B1"] = _unit("B1", 2, 3, [o.call(1) + Vector2(0, 40)])
	units["A5"] = _unit("A5", 1, 2, [o.call(5)])
	units["A8"] = _unit("A8", 1, 1, [o.call(8)])
	units["B8"] = _unit("B8", 2, 1, [o.call(8) + Vector2(20, 20)])
	units["A9"] = _unit("A9", 1, 1, [o.call(9)])
	units["SRC_ALIVE"] = _unit("SRC_ALIVE", 1, 1, [Vector2(1700, 2300)])
	units["SRC_DEAD"] = _unit("SRC_DEAD", 2, 1, [Vector2(1700, 2200)])
	units.SRC_DEAD.models[0]["alive"] = false
	units["VE_P2"] = _unit("VE_P2", 2, 1, [Vector2(100, 2300)])
	units.VE_P2.flags["effect_sticky_objective_control"] = "L4"
	units["VE_P2_ON5"] = _unit("VE_P2_ON5", 2, 1, [Vector2(150, 2300)])
	units.VE_P2_ON5.flags["effect_sticky_objective_control"] = "L5"
	units["VE_DEAD"] = _unit("VE_DEAD", 1, 1, [Vector2(200, 2300)])
	units.VE_DEAD.flags["effect_sticky_objective_control"] = "L6"
	units.VE_DEAD.models[0]["alive"] = false
	units["VE_P1_ON1"] = _unit("VE_P1_ON1", 1, 1, [Vector2(250, 2300)])
	units.VE_P1_ON1.flags["effect_sticky_objective_control"] = "L1"
	units["STICKY_ABIL"] = _unit("STICKY_ABIL", 1, 1, [o.call(5) + Vector2(0, 30)])
	units.STICKY_ABIL.meta.abilities = [{"name": "Objective Secured"}]
	units["STICKY_ABIL_BS"] = _unit("STICKY_ABIL_BS", 2, 1, [o.call(1) + Vector2(0, -30)])
	units.STICKY_ABIL_BS.meta.abilities = ["Objective Secured"]
	units.STICKY_ABIL_BS.flags["battle_shocked"] = true
	var lmm := {
		"objective_control_state": {"L0": 1, "L1": 1, "L2": 2, "L3": 1, "L4": 0, "L5": 0, "L6": 1, "L7": 2, "L8": 2, "L9": 0},
		"sticky_objectives": {
			"L0": {"player": 1, "source_unit_id": ""},
			"L1": {"player": 1, "source_unit_id": "SRC_ALIVE"},
			"L2": {"player": 2, "source_unit_id": "SRC_DEAD"},
			"L3": {"player": 1, "source_unit_id": "SRC_ALIVE"},
			"L7": {"player": 2, "source_unit_id": "NO_SUCH_UNIT"},
		},
		"removed_objectives": ["L8"], "burned_objectives_arr": ["L9"],
	}
	out.append({"id": "locks", "state": _base_state(lobjs, units, lmm), "feats": []})

	# G4 OC sources and battle shock of attached units
	var bobj := {"id": "OBJ_S", "position": Vector2(880, 1200), "zone": "no_mans_land"}
	units = {}
	var near := func(i: int) -> Array: return _row(860 + (i % 3) * 8, 1180 + (i / 3) * 8, 3, 10.0)
	units["BG1"] = _unit("BG1", 1, 2, near.call(0))
	units["LD1"] = _unit("LD1", 1, 1, near.call(1))
	units.LD1["attached_to"] = "BG1"
	units.BG1.attachment_data.attached_characters = ["LD1"]
	units.LD1.flags["battle_shocked"] = true
	units["BG2"] = _unit("BG2", 2, 2, near.call(2))
	units["LD2"] = _unit("LD2", 2, 3, near.call(3))
	units.LD2["attached_to"] = "BG2"          # back-pointer only
	units.BG2.flags["battle_shocked"] = true
	units["BG3"] = _unit("BG3", 1, 1, near.call(4))
	units["LD3"] = _unit("LD3", 1, 4, near.call(5))
	units.BG3.attachment_data.attached_characters = ["LD3"]   # forward list only
	units.BG3.flags["battle_shocked"] = true
	for m in units.BG3.models:
		m["alive"] = false                                     # wiped bodyguard: leader not shocked
	units["RES"] = _unit("RES", 2, 5, near.call(6))
	units.RES["status"] = 7
	units["UND"] = _unit("UND", 2, 5, near.call(7))
	units.UND["status"] = 0
	units["NULLPOS"] = _unit("NULLPOS", 1, 3, near.call(8))
	units.NULLPOS.models[0]["position"] = null
	units["OVR"] = _unit("OVR", 2, 1, near.call(0))
	units.OVR.flags["effect_oc_override"] = 4
	units.OVR.flags[FLAG_PLUS_OC] = 2
	units["ZERO_PLUS"] = _unit("ZERO_PLUS", 1, 0, near.call(1))
	units.ZERO_PLUS.flags[FLAG_PLUS_OC] = 1
	units["PROF"] = _unit("PROF", 2, 2, _row(860, 1240, 4, 12.0))
	units.PROF.meta["model_profiles"] = {"big": {"stats_override": {"objective_control": 5}}, "none": {"stats_override": {}}, "zero": {"stats_override": {"objective_control": 0}}}
	units.PROF.models[0]["model_type"] = "big"
	units.PROF.models[1]["model_type"] = "none"
	units.PROF.models[2]["model_type"] = "zero"
	units.PROF.models[3]["model_type"] = "unknown_profile"
	units["FLOATS"] = _unit("FLOATS", 1, 2, near.call(2))
	units.FLOATS["owner"] = 1.0
	units.FLOATS["status"] = 2.0
	units.FLOATS.meta.stats["objective_control"] = 2.0
	units["NEG"] = _unit("NEG", 2, 1, near.call(3))
	units.NEG.flags[FLAG_PLUS_OC] = -3
	units["OWNER3"] = _unit("OWNER3", 3, 9, near.call(4))
	units["ALLDEAD"] = _unit("ALLDEAD", 2, 2, near.call(5))
	for m in units.ALLDEAD.models:
		m["alive"] = false
	out.append({"id": "oc_sources", "state": _base_state([bobj], units, {"objective_control_state": {"OBJ_S": 2}}), "feats": []})
	return out

# ---------------------------------------------------------------------- op sequences

func _ops_kills() -> Dictionary:
	var units := {
		"A1": _unit("A1", 1, 1, [Vector2(100, 100)]), "A2": _unit("A2", 1, 1, [Vector2(200, 100)]),
		"B1": _unit("B1", 2, 1, [Vector2(100, 900)]), "B2": _unit("B2", 2, 1, [Vector2(200, 900)]), "B3": _unit("B3", 2, 1, [Vector2(300, 900)]),
	}
	var start := _base_state([], units, {})
	var ops := [["snapshot"], ["record", 1], ["record_detailed", 2, 1], ["kill", "B1"], ["count"], ["count"],
		["kill", "A2"], ["count"], ["round", 3], ["count"], ["snapshot"], ["kill", "B2"], ["count"], ["reset"],
		["record", 2], ["record_detailed", 1, 2], ["round", 4], ["record", 1], ["kill", "B3"], ["snapshot"], ["count"]]
	_setup(start, [])
	var steps: Array = []
	for op in ops:
		match str(op[0]):
			"snapshot":
				mm.snapshot_alive_units()
			"record":
				mm.record_unit_destroyed(int(op[1]))
			"record_detailed":
				mm.record_unit_destroyed_detailed(int(op[1]), int(op[2]))
			"kill":
				for m in gs.state.units[op[1]].models:
					m["alive"] = false
			"count":
				mm.count_destroyed_units_this_round()
			"round":
				gs.state.meta["battle_round"] = int(op[1])
			"reset":
				mm.reset_round_kills()
		var save: Dictionary = mm.get_state_for_save()
		steps.append({"kills_this_round": save.kills_this_round, "kills_per_round": save.kills_per_round,
			"units_alive_at_round_start": save.units_alive_at_round_start,
			"turn": {"1": mm._kills_this_turn_11e(1), "2": mm._kills_this_turn_11e(2)}})
	return {"start": start, "ops": ops, "steps": steps}

func _ops_vp() -> Dictionary:
	var start := _base_state([], {}, {})
	start["players"] = {"1": {"cp": 0, "vp": 3, "primary_vp": 0}}
	var ops := [["award", 1, 6, "command"], ["award", 1, 12, "eot"], ["award", 1, 5, "eot"], ["award", 1, 0, "eot"],
		["award", 1, -2, "eot"], ["new_turn"], ["award", 1, 15, "command"], ["new_turn"], ["award", 1, 14, "eot"],
		["award", 1, 20, "eog"], ["award", 1, 1, "eog"], ["award", 2, 4, "command"], ["award", 2, 30, "eog"], ["new_turn"],
		["award", 2, 15, "command"], ["award", 2, 9, "eog"]]
	_setup(start, [])
	var steps: Array = []
	for op in ops:
		_vp_signals.clear()
		match str(op[0]):
			"award":
				mm._award_primary_vp_11e(int(op[1]), int(op[2]), "test", str(op[3]))
			"new_turn":
				mm._primary_vp_this_turn = {"1": 0, "2": 0}
		steps.append({"players": gs.state.players.duplicate(true), "primary_vp_this_turn": mm._primary_vp_this_turn.duplicate(true), "signals": _vp_signals.duplicate(true)})
	return {"start": start, "ops": ops, "steps": steps}

func _ops_sticky() -> Dictionary:
	var objs := [{"id": "S1", "position": Vector2(400, 400)}, {"id": "S2", "position": Vector2(800, 400)}, {"id": "S3", "position": Vector2(1200, 400)}]
	var start := _base_state(objs, {}, {"objective_control_state": {"S1": 0, "S2": 2, "S3": 1}})
	var ops := [["secure", "S1", 1, ""], ["secure", "S2", 1, "U9"], ["lock", "S3", 2, "U1"], ["lock", "S3", 1, "U2"],
		["lock", "", 1, "U3"], ["lock", "S2", 2, "U4"], ["clear", 1], ["secure", "S1", 2, ""], ["clear", 2], ["clear", 1]]
	_setup(start, [])
	var steps: Array = []
	for op in ops:
		var ret = null
		match str(op[0]):
			"secure":
				mm.secure_objective(str(op[1]), int(op[2]), str(op[3]))
			"lock":
				ret = mm.lock_objective_via_stratagem(str(op[1]), int(op[2]), str(op[3]))
			"clear":
				mm.clear_sticky_objectives_for_player(int(op[1]))
		var sec := {}
		for o in objs:
			sec[o.id] = mm.is_objective_secured(o.id)
		steps.append({"ret": ret, "sticky": mm._sticky_objectives.duplicate(true), "control": mm.objective_control_state.duplicate(true), "secured": sec})
	return {"start": start, "ops": ops, "steps": steps}

# ---------------------------------------------------------------------- io

func _read_gz_json(path: String):
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.is_empty():
		return null
	var raw := bytes.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP)
	return JSON.parse_string(raw.get_string_from_utf8())

func _git_commit() -> String:
	var o: Array = []
	var code := OS.execute("git", ["-C", ProjectSettings.globalize_path("res://"), "rev-parse", "HEAD"], o)
	if code != 0 or o.is_empty():
		return ""
	var sha := str(o[0]).strip_edges()
	var st := []
	if OS.execute("git", ["-C", ProjectSettings.globalize_path("res://"), "status", "--porcelain", "--", "."], st) == 0 \
			and not st.is_empty() and str(st[0]).strip_edges() != "":
		sha += "-dirty"
	return sha

# Lossless JSON (same writer as export_attack_goldens_11e.gd): floats with 17
# significant digits and a "."; dictionary keys sorted as strings; Vector2 ->
# {"x","y"}; PackedVector2Array -> [{"x","y"}].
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
		TYPE_VECTOR2:
			_json({"x": v.x, "y": v.y}, out)
		TYPE_PACKED_VECTOR2_ARRAY:
			var arr: Array = []
			for p in v:
				arr.append({"x": p.x, "y": p.y})
			_json(arr, out)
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
