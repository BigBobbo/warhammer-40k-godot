extends SceneTree

# Parity oracle for Orks / Adeptus Custodes pre-game SCOUT moves and RAPID INGRESS (session AI2), on
# the detachment pairings and builder-pool armies of export_setup_rules_goldens.gd (army load +
# apply_army_to_game_state, detachment enhancements on legal bearers). Godot has no other codex
# pre-game move for these factions (ScoutPhase / FirstTurnRollOffPhase call no codex hook; codex
# Scouts grants, e.g. Minefield Detail, reach the Scout phase through get_scout_distance).
#   scout   (15 pairings) every unit with Scouts deployed in its own zone (rows of slots), the
#           anchors and one screen unit per player (just outside its zone) deployed as the enemy;
#           ScoutPhase entered; then, in the phase's own order (the active player's first pending
#           unit), BEGIN_SCOUT_MOVE executed, SET_SCOUT_MODEL_DEST verdicts for model 0 (straight
#           ahead by its Scout distance -0.5" and +0.5", toward the nearest enemy model by -0.5",
#           off the board), SKIP_SCOUT_MOVE executed; results + the phase members after + how often
#           the phase emitted phase_completed (the last SKIP completes it).
#   rapid   (pairings 0-2, both directions) battle round 2, Movement phase of the active player with
#           every other unit in reserves (deep_strike where it has Deep Strike, else
#           strategic_reserves) and 3 CP for the defender; per defender reserve unit, from the same
#           snapshot (it restores the StratagemManager usage too): END_MOVEMENT executed (the Rapid
#           Ingress offer), USE_RAPID_INGRESS verdict, and when valid executed, then
#           PLACE_RAPID_INGRESS_REINFORCEMENT verdicts at three probes (mid-board, next to the enemy
#           anchor, own flank edge).
# Model positions are stored per unit and probe, so the TS side replays identical actions.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   node 40k/tools/parity/gen_army_data_pool.mjs /tmp/army-data-pool.json
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_setup_moves_goldens.gd -- --pool=/tmp/army-data-pool.json \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-setup-moves-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-setup-moves-goldens.json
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
		_out_path = "user://parity/godot-setup-moves-goldens.json"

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
		push_error("[MovesGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	GameConstants.edition = 11
	_gs = root.get_node("GameState")
	_al = root.get_node("ArmyListManager")
	var pool = _read(_pool_path)
	if not pool is Dictionary:
		push_error("[MovesGoldens] cannot read --pool=%s" % _pool_path)
		return 2
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(SAVE))
	base.units = {}
	base.factions = {}
	base.meta["phase"] = 4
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
		var applied: Dictionary = _gs.create_snapshot()
		var rec := {"pick": pick, "stratagem_manager": applied.get("stratagem_manager", {}).duplicate(true)}
		_anchors(_gs.state)
		var anchored: Dictionary = _gs.create_snapshot()
		rec["scout"] = _scout(anchored)
		if i < 3:
			rec["rapid"] = _rapid(anchored)
		pairings.append(rec)
		print("[MovesGoldens] pairing %d: %s / %s — %d scout steps, %d rapid cycles" % [i, pick["adeptus-custodes"].detachment, pick["orks"].detachment, rec.scout.steps.size(), rec.get("rapid", []).size()])
	DirAccess.remove_absolute(ProjectSettings.globalize_path("user://armies/%s.json" % PROBE))
	var out := {"header": Lib.header("setup_moves", {"format": "w40k-setup-moves-goldens", "format_version": 1}),
		"save": SAVE.get_file(), "base": base, "pool": pool, "positions": _positions, "pairings": pairings}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[MovesGoldens] wrote %s (%d pairings)" % [_out_path, pairings.size()])
	return 0

func _anchors(s: Dictionary) -> void:
	for p in ANCHORS:
		var aid: String = ANCHORS[p][0]
		var pos := _formation(aid, s.units[aid], "anchor", ANCHORS[p][1])
		s.units[aid]["status"] = 2
		for k in range(s.units[aid].models.size()):
			s.units[aid].models[k]["position"] = {"x": pos[k].x, "y": pos[k].y}

func _verdict(v: Dictionary) -> Dictionary:
	return {"valid": bool(v.get("valid", false)), "errors": v.get("errors", [])}

func _res(r: Dictionary) -> Dictionary:
	return {"success": bool(r.get("success", false)), "errors": r.get("errors", []), "error": str(r.get("error", ""))}

## Scouts: every Scouts unit of each player deployed on a slot of its own zone.
func _scout(snap: Dictionary) -> Dictionary:
	_gs.load_from_snapshot(snap.duplicate(true))
	var s: Dictionary = _gs.state
	var placed := {}
	for p in [1, 2]:
		var k := 0
		var ids: Array = s.units.keys()
		ids.sort()
		for uid in ids:
			var u: Dictionary = s.units[uid]
			if int(u.owner) != p or int(u.get("status", 0)) != 0 or not _gs.unit_has_scout(uid):
				continue
			var slot := Vector2(3.0 + 6.0 * (k % 7), (4.0 if p == 1 else 56.0) if k < 7 else (11.0 if p == 1 else 49.0))
			if k >= 7:
				slot.x = 12.0 + 4.0 * ((k - 7) % 6)
			k += 1
			var pos := _formation(uid, u, "scout_slot", slot)
			u["status"] = 2
			for m in range(u.models.size()):
				u.models[m]["position"] = {"x": pos[m].x, "y": pos[m].y}
			placed[str(uid)] = true
	# screens: the first other undeployed unit of each player, set up just outside its own zone, so a
	# Scout move toward it can end within 9" of an enemy
	var screens := {}
	for p in [1, 2]:
		var ids2: Array = s.units.keys()
		ids2.sort()
		for uid in ids2:
			var u: Dictionary = s.units[uid]
			if int(u.owner) != p or int(u.get("status", 0)) != 0 or uid == ANCHORS[p][0]:
				continue
			var spos := _formation(uid, u, "screen", Vector2(22.0, 18.0) if p == 2 else Vector2(22.0, 42.0))
			u["status"] = 2
			for m in range(u.models.size()):
				u.models[m]["position"] = {"x": spos[m].x, "y": spos[m].y}
			screens[str(p)] = str(uid)
			break
	s.meta["phase"] = 4
	s.meta["active_player"] = 1
	var phase = load("res://phases/ScoutPhase.gd").new()
	root.add_child(phase)
	# the phase is PhaseManager's current one, as in the game (BasePhase only emits phase_completed
	# for the current instance)
	var pm = root.get_node("PhaseManager")
	var prev_phase = pm.current_phase_instance
	pm.current_phase_instance = phase
	var done := [0]
	phase.phase_completed.connect(func(): done[0] += 1)
	phase.enter_phase(_gs.create_snapshot())
	var steps: Array = []
	var rec := {"placed": placed.keys(), "screens": screens, "entered": _scout_view(phase)}
	rec.entered["phase_completed"] = done[0]
	for _g in range(200):
		var p: int = _gs.get_active_player()
		var pend: Array = phase.scout_units_pending.get(p, [])
		if pend.is_empty():
			pend = phase.scout_units_pending.get(3 - p, [])
			if pend.is_empty():
				break
		var uid: String = pend[0]
		var u: Dictionary = s.units[uid]
		var st := {"unit_id": uid, "player": int(u.owner), "active": p}
		st["begin"] = _res(phase.execute_action({"type": "BEGIN_SCOUT_MOVE", "unit_id": uid, "player": int(u.owner)}))
		var d := float(_gs.get_scout_distance(uid))
		var m0: Dictionary = u.models[0]
		var p0 := Vector2(float(m0.position.x), float(m0.position.y))
		var dir := 1.0 if int(u.owner) == 1 else -1.0
		# toward the nearest enemy model, by the Scout distance -0.5" (within reach; may end within 9")
		var best := Vector2.ZERO
		var best_d := INF
		for oid in s.units:
			var o: Dictionary = s.units[oid]
			if int(o.get("owner", 0)) == int(u.owner) or int(o.get("status", 0)) != 2:
				continue
			for om in o.get("models", []):
				if om.get("position", null) == null or not om.get("alive", true):
					continue
				var op := Vector2(float(om.position.x), float(om.position.y))
				if op.distance_to(p0) < best_d:
					best_d = op.distance_to(p0)
					best = op
		var toward := p0 + (best - p0).normalized() * (d - 0.5) * PX if best_d < INF else p0
		var dests := {"short": {"x": p0.x, "y": p0.y + dir * (d - 0.5) * PX}, "long": {"x": p0.x, "y": p0.y + dir * (d + 0.5) * PX},
			"near_enemy": {"x": toward.x, "y": toward.y}, "off_board": {"x": -2.0 * PX, "y": p0.y}}
		st["scout_distance"] = d
		st["dests"] = dests
		var vs := {}
		for k2 in dests:
			vs[k2] = _verdict(phase.validate_action({"type": "SET_SCOUT_MODEL_DEST", "unit_id": uid, "model_id": str(m0.get("id", "m1")), "destination": dests[k2], "player": int(u.owner)}))
		st["verdicts"] = vs
		var before: int = done[0]
		st["skip"] = _res(phase.execute_action({"type": "SKIP_SCOUT_MOVE", "unit_id": uid, "player": int(u.owner)}))
		st["after"] = _scout_view(phase)
		st.after["phase_completed"] = done[0] - before
		steps.append(st)
		if not st.skip.success:
			break
	rec["steps"] = steps
	pm.current_phase_instance = prev_phase
	root.remove_child(phase)
	phase.free()
	return rec

func _scout_view(phase) -> Dictionary:
	return {"active": int(_gs.get_active_player()), "pending": {"1": phase.scout_units_pending.get(1, []).duplicate(), "2": phase.scout_units_pending.get(2, []).duplicate()},
		"completed": phase.scout_units_completed.duplicate(), "current": int(phase.current_scout_player)}

## Rapid Ingress, both directions, every defender reserve unit, from the same snapshot each time.
func _rapid(snap: Dictionary) -> Array:
	var cycles: Array = []
	for dirn in [[1, 2], [2, 1]]:
		var active: int = dirn[0]
		var def: int = dirn[1]
		_gs.load_from_snapshot(snap.duplicate(true))
		var s: Dictionary = _gs.state
		for uid in s.units:
			if int(s.units[uid].get("status", 0)) == 0:
				s.units[uid]["status"] = 7
				s.units[uid]["reserve_type"] = "deep_strike" if _gs.unit_has_deep_strike(uid) else "strategic_reserves"
		s.meta["phase"] = 7
		s.meta["battle_round"] = 2
		s.meta["active_player"] = active
		s.players[str(def)]["cp"] = 3
		var cyc_snap: Dictionary = _gs.create_snapshot()
		var ids: Array = s.units.keys()
		ids.sort()
		for uid in ids:
			if int(s.units[uid].get("status", 0)) != 7 or int(s.units[uid].owner) != def:
				continue
			_gs.load_from_snapshot(cyc_snap.duplicate(true))
			var mv = load("res://phases/MovementPhase.gd").new()
			root.add_child(mv)
			mv.enter_phase(_gs.create_snapshot())
			var c := {"active": active, "defender": def, "unit_id": str(uid)}
			var er: Dictionary = mv.execute_action({"type": "END_MOVEMENT", "player": active})
			c["end"] = {"success": bool(er.get("success", false)), "awaiting": bool(er.get("awaiting_rapid_ingress", false)),
				"eligible": er.get("rapid_ingress_eligible_units", []), "errors": er.get("errors", [])}
			c["use"] = _verdict(mv.validate_action({"type": "USE_RAPID_INGRESS", "unit_id": uid, "player": def}))
			if c.use.valid:
				c["use_exec"] = _res(mv.execute_action({"type": "USE_RAPID_INGRESS", "unit_id": uid, "player": def}))
				c["cp_after"] = int(_gs.state.players[str(def)].get("cp", 0))
				var place := {}
				for probe in ARRIVE_PROBES[def]:
					var mp := _formation(str(uid), _gs.state.units[uid], "a_" + probe, ARRIVE_PROBES[def][probe])
					place[probe] = _verdict(mv.validate_action({"type": "PLACE_RAPID_INGRESS_REINFORCEMENT", "unit_id": uid, "model_positions": mp, "model_rotations": mp.map(func(_x): return 0.0), "player": def}))
				c["place"] = place
			cycles.append(c)
			root.remove_child(mv)
			mv.free()
	return cycles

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

