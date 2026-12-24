extends SceneTree

# Parity oracle for Orks / Adeptus Custodes SETUP placement rules (session AI2): where a unit may be
# set up, on the same 15 detachment pairings and builder-pool armies as export_setup_rules_goldens.gd
# (army load + apply_army_to_game_state, detachment enhancements on legal bearers):
#   - DeploymentPhase DEPLOY_UNIT verdicts (validate_action) for every not-yet-deployed unit at four
#     probes: own deployment zone, mid-board (no-man's land, >9" from enemies: Infiltrators), next to
#     an enemy unit outside its zone (<9"), inside the enemy zone;
#   - MovementPhase PLACE_REINFORCEMENT verdicts for every unit in reserves (deep_strike and
#     strategic_reserves), battle rounds 1 and 2, at three probes: mid-board (>9"), next to an enemy
#     (<9"), the player's own flank edge (within 6" of a battlefield edge): Deep Strike eligibility,
#     the round-1 ban and its codex exceptions (Lightning Descent, Ork first-round ingress), the 9"
#     rule, the 6" edge rule, and the codex arrival restrictions (Arae-Shrike).
# One anchor unit per player is deployed first (P1 at (22", 11"), P2 at (22", 49")) as the enemy
# the probes measure against. Each Movement phase entry records the start-of-phase stratagem window
# it opened (BasePhase.validate_action does not wait on one; the TS side declines it before validating). Model positions are rows of five around the probe point (spacing from
# the largest base + 16 px) and are stored per unit and probe, so the TS side replays identical
# actions.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   node 40k/tools/parity/gen_army_data_pool.mjs /tmp/army-data-pool.json
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_setup_placement_goldens.gd -- --pool=/tmp/army-data-pool.json \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-setup-placement-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-setup-placement-goldens.json
#
# Pure tooling: changes no game behaviour; writes only user://armies/_setup_probe.json (removed).

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const ER := preload("res://scripts/codex/EnhancementRules11e.gd")
const OE := preload("res://scripts/codex/orks/OrkEnhancements11e.gd")
const SAVE := "res://tests/saves/cus11e_c5_active.w40ksave"
const PROBE := "_setup_probe"
const FACTIONS := {"adeptus-custodes": 1, "orks": 2}
const PX := 40.0
const ANCHORS := {1: ["U_CUSTODIAN_GUARD_SODALITY_A", Vector2(22, 11)], 2: ["U_BOYZ_A", Vector2(22, 49)]}
# probe points in inches, per player: [own zone, mid, near enemy (outside its zone), enemy zone]
const DEPLOY_PROBES := {1: {"own": Vector2(6, 4), "mid": Vector2(22, 30), "near_enemy": Vector2(22, 42), "enemy_zone": Vector2(6, 56)},
	2: {"own": Vector2(6, 56), "mid": Vector2(22, 30), "near_enemy": Vector2(22, 18), "enemy_zone": Vector2(6, 4)}}
const ARRIVE_PROBES := {1: {"mid": Vector2(22, 30), "near_enemy": Vector2(22, 42), "edge": Vector2(3, 24)},
	2: {"mid": Vector2(22, 30), "near_enemy": Vector2(22, 18), "edge": Vector2(41, 36)}}

var _out_path := ""
var _pool_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var _gs
var _al
var _positions := {}   # "uid|probe" -> model positions (px dicts)

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--pool="):
			_pool_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-setup-placement-goldens.json"

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

func _read(path: String):
	return JSON.parse_string(FileAccess.get_file_as_string(path))

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[PlacementGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	GameConstants.edition = 11
	_gs = root.get_node("GameState")
	_al = root.get_node("ArmyListManager")
	var pool = _read(_pool_path)
	if not pool is Dictionary:
		push_error("[PlacementGoldens] cannot read --pool=%s" % _pool_path)
		return 2
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	base.units = {}
	base.factions = {}
	base.meta["phase"] = 1
	base.meta["active_player"] = 1
	base.meta["battle_round"] = 1
	var enh_by_id := {}
	for e in _read("res://data/40kdc/enhancements.json"):
		enh_by_id[str(e.get("id", ""))] = e
	var dets := {"adeptus-custodes": [], "orks": []}
	for d in _read("res://data/40kdc/detachments.json"):
		var fid := str(d.get("faction_id", ""))
		if not dets.has(fid) or d.has("superseded_by_codex"):
			continue
		var enhs: Array = []
		for eid in d.get("enhancement_ids", []):
			var r = enh_by_id.get(str(eid), null)
			if r is Dictionary and str(r.get("rules_text", "")) != "" and not r.has("superseded_by_codex"):
				enhs.append(str(r.name))
		dets[fid].append({"name": str(d.name), "enhancements": enhs})
	var n_pair: int = maxi(dets["orks"].size(), dets["adeptus-custodes"].size())
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path("user://armies"))
	var pairings: Array = []
	for i in range(n_pair):
		var pick := {}
		_gs.load_from_snapshot(base.duplicate(true))
		for fid in FACTIONS:
			var player: int = FACTIONS[fid]
			var det: Dictionary = dets[fid][i % dets[fid].size()]
			var built := _army(pool[fid], fid, det)
			pick[fid] = {"detachment": det.name, "enhanced": built.enhanced}
			var fw := FileAccess.open("user://armies/%s.json" % PROBE, FileAccess.WRITE)
			fw.store_string(JSON.stringify(built.army))
			fw.close()
			var loaded: Dictionary = _al.load_army_list(PROBE, player)
			_al.apply_army_to_game_state(loaded, player)
		pairings.append(_record(pick))
		print("[PlacementGoldens] pairing %d: %s / %s" % [i, pick["adeptus-custodes"].detachment, pick["orks"].detachment])
	DirAccess.remove_absolute(ProjectSettings.globalize_path("user://armies/%s.json" % PROBE))
	var out := {"header": Lib.header("setup_placement", {"format": "w40k-setup-placement-goldens", "format_version": 1}),
		"save": SAVE.get_file(), "base": base, "pool": pool, "positions": _positions, "pairings": pairings}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[PlacementGoldens] wrote %s (%d pairings)" % [_out_path, pairings.size()])
	return 0

## The faction's pool army in detachment `det`, each of its enhancements on a copy of the first
## pool unit the load-time validator accepts as a bearer.
func _army(src: Dictionary, fid: String, det: Dictionary) -> Dictionary:
	var army: Dictionary = src.duplicate(true)
	army.faction["detachment"] = det.name
	army.faction.erase("detachments")
	var enhanced: Array = []
	var k := 0
	for name in det.enhancements:
		for uid in src.units:
			var u: Dictionary = src.units[uid]
			var problem := ""
			if fid == "orks":
				var rec: Dictionary = OE.record(det.name, name)
				var kws: Array = OE._unit_kw_set(u)
				if rec.is_empty() or "EPIC HERO" in kws:
					problem = "x"
				elif not bool(rec.get("upgrade_tag", false)) and not "CHARACTER" in kws:
					problem = "x"
				else:
					problem = OE.bearer_problem(rec, u)
			else:
				var r: Dictionary = ER.find_enhancement(det.name, name)
				problem = ER.bearer_problem(r, u, ER.is_upgrade(r) if not r.is_empty() else false)
			if problem != "":
				continue
			k += 1
			var c: Dictionary = u.duplicate(true)
			var nid := "U_ENH_%d" % k
			c["id"] = nid
			c.meta["enhancements"] = [name]
			army.units[nid] = c
			enhanced.append({"unit_id": nid, "from": str(uid), "enhancement": name})
			break
	return {"army": army, "enhanced": enhanced}

## Model positions (px) for `u` centred on `c` (inches): rows of five, spacing = largest base + 16 px.
func _formation(uid: String, u: Dictionary, probe: String, c: Vector2) -> Array:
	var key := uid + "|" + probe
	if _positions.has(key):
		return _positions[key]
	var models: Array = u.get("models", [])
	var step := 32.0
	for m in models:
		var mm := float(m.get("base_mm", 32))
		var dims = m.get("base_dimensions", null)
		if str(m.get("base_type", "circular")) != "circular" and dims is Dictionary:
			mm = maxf(float(dims.get("length", 0)), float(dims.get("width", 0)))
		step = maxf(step, mm * PX / 25.4)
	step += 16.0
	var n := models.size()
	var cols := mini(5, n)
	var rows := int(ceil(float(n) / float(cols))) if cols > 0 else 0
	var out: Array = []
	for i in range(n):
		var r := i / cols
		var col := i % cols
		var in_row := (n - r * cols) if r == rows - 1 else cols
		out.append({"x": c.x * PX + (col - (in_row - 1) / 2.0) * step, "y": c.y * PX + (r - (rows - 1) / 2.0) * step})
	_positions[key] = out
	return out

func _verdict(v: Dictionary) -> Dictionary:
	return {"valid": bool(v.get("valid", false)), "errors": v.get("errors", [])}

func _record(pick: Dictionary) -> Dictionary:
	var s: Dictionary = _gs.state
	# anchors: one deployed unit per player
	for p in ANCHORS:
		var aid: String = ANCHORS[p][0]
		var pos := _formation(aid, s.units[aid], "anchor", ANCHORS[p][1])
		s.units[aid]["status"] = 2
		for k in range(s.units[aid].models.size()):
			s.units[aid].models[k]["position"] = {"x": pos[k].x, "y": pos[k].y}
	var rec := {"pick": pick, "deploy": {}, "arrive": {}, "windows": {}}
	# --- Deployment ---
	s.meta["phase"] = 1
	var dep = load("res://phases/DeploymentPhase.gd").new()
	root.add_child(dep)
	dep.enter_phase(_gs.create_snapshot())
	for uid in s.units:
		if int(s.units[uid].get("status", 0)) != 0:
			continue
		var p := int(s.units[uid].owner)
		s.meta["active_player"] = p
		var row := {}
		for probe in DEPLOY_PROBES[p]:
			var mp := _formation(uid, s.units[uid], probe, DEPLOY_PROBES[p][probe])
			row[probe] = _verdict(dep.validate_action({"type": "DEPLOY_UNIT", "unit_id": uid, "model_positions": mp, "model_rotations": mp.map(func(_x): return 0.0), "player": p}))
		rec.deploy[str(uid)] = row
	root.remove_child(dep)
	dep.free()
	# --- Reinforcements (Movement phase) ---
	for uid in s.units:
		if int(s.units[uid].get("status", 0)) == 0:
			s.units[uid]["status"] = 7
	s.meta["phase"] = 7
	for rnd in [1, 2]:
		s.meta["battle_round"] = rnd
		for rt in ["deep_strike", "strategic_reserves"]:
			for uid in s.units:
				if int(s.units[uid].get("status", 0)) == 7:
					s.units[uid]["reserve_type"] = rt
			for p in [1, 2]:
				s.meta["active_player"] = p
				var mv = load("res://phases/MovementPhase.gd").new()
				root.add_child(mv)
				mv.enter_phase(_gs.create_snapshot())
				s.meta["active_player"] = p
				# a start-of-phase stratagem window (validate_action does not wait on it; execute_action would)
				var wp: Dictionary = mv.get_pending_stratagem_window()
				rec.windows["%d|%s|%d" % [rnd, rt, p]] = {} if wp.is_empty() else {"player": int(wp.get("player", 0)), "window_id": str(wp.get("window_id", "")),
					"offers": wp.get("offers", []).map(func(o): return str(o.get("stratagem_id", o.get("id", ""))) if o is Dictionary else str(o))}
				for uid in s.units:
					if int(s.units[uid].get("status", 0)) != 7 or int(s.units[uid].owner) != p:
						continue
					var row := {}
					for probe in ARRIVE_PROBES[p]:
						var mp := _formation(uid, s.units[uid], "a_" + probe, ARRIVE_PROBES[p][probe])
						row[probe] = _verdict(mv.validate_action({"type": "PLACE_REINFORCEMENT", "unit_id": uid, "model_positions": mp, "model_rotations": mp.map(func(_x): return 0.0), "player": p}))
					rec.arrive["%d|%s|%s" % [rnd, rt, uid]] = row
				root.remove_child(mv)
				mv.free()
	return rec
