extends SceneTree

# Parity oracle for the Ork phase-side one-offs of the Shooting phase (session
# Z1, checklist 3.2), run on Godot test boards set to the Shooting phase:
#   Throat Slittas  _process_select_shooter prompt, _validate_/_process_use_ /
#                   _process_decline_throat_slittas, the AI atomic SHOOT
#                   auto-resolve (_resolve_throat_slittas on the phase _rng)
#   Big Booms       _process_assign_target (supa-kannon: rng_for_action +
#                   UnitAbilityManager.roll_big_booms_concussive_wave) and
#                   _process_complete_shooting_for_unit (D3 mortal wounds)
#   Swift as the Eagle  _check_swift_as_the_eagle at the end of the shooter's
#                   activation (_process_complete_shooting_for_unit), then
#                   _validate_ / _process_use_ / _process_decline_swift_as_the_eagle.
#                   At 11e the prompt is unreachable: the Custodes rows are window
#                   stratagems, not implemented, and their codex validate needs a
#                   target, while the check asks can_use_stratagem with no window
#                   and no target; GO GET 'EM! has no 11e row. "as_shipped" records
#                   that (nothing offered, no draw); "forced_pending" sets the
#                   prompt's members as the activation's end would and drives
#                   USE / DECLINE (use_stratagem's outcome on CP / usage included).
#   Hop Splat       _process_confirm_targets with Unpredictable Genius rolling
#                   2/3 and several candidates (the Hop Splat window opens), then
#                   _ork11e_resume_after_hop_splat (declined / used)
# The RNG runs in test mode: set_test_seed(TEST_SEED) right BEFORE the phase
# Node is made, so its `_rng` is the counter-0 generator, then `burn` extra
# make_rng() calls (to vary the rolls). Each case records the moved units'
# positions as written (plain {x, y} dictionaries, no Vector2) so the TS side
# rebuilds the same board.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_ork_shooting_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-ork-shooting-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-ork-shooting-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
var OrkDet
var RulesEngineScript
const TS_SAVE := "res://tests/saves/mirror_orks_postdeploy.w40ksave"
const HS_SAVE := "res://tests/saves/ork11e_enh_madcap_shoot.w40ksave"
const TEST_SEED := 4242

var _out_path := ""
var _allow_dirty := false
var _frames := 0
var _done := false
var _gs
var _ai
var _phase = null

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-ork-shooting-goldens.json"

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
		push_error("[OrkShootingGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	RulesEngineScript = load("res://autoloads/RulesEngine.gd")
	OrkDet = load("res://scripts/codex/orks/OrkDetachments11e.gd")
	_gs = root.get_node("GameState")
	_ai = root.get_node("AIPlayer")
	GameConstants.edition = 11
	var ts_base := _load(TS_SAVE)
	var hs_base := _load(HS_SAVE)
	if ts_base.is_empty() or hs_base.is_empty():
		return 2
	var out := {
		"header": Lib.header("ork_shooting", {"format": "w40k-ork-shooting-goldens", "format_version": 1, "test_seed": TEST_SEED}),
		"throat_slittas": _ts_cases(ts_base),
		"big_booms": _bb_cases(ts_base),
		"hop_splat": _hs_cases(hs_base),
		"swift": _swift_cases(hs_base),
	}
	_end_phase()
	RulesEngineScript.set_test_seed(-1)
	print("[OrkShootingGoldens] throat_slittas=%d big_booms=%d hop_splat=%d swift=%d" % [out.throat_slittas.cases.size(), out.big_booms.cases.size(), out.hop_splat.cases.size(), out.swift.cases.size()])
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[OrkShootingGoldens] wrote %s" % _out_path)
	return 0

func _load(path: String) -> Dictionary:
	var base: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(path))
	if base.is_empty():
		push_error("[OrkShootingGoldens] cannot read %s" % path)
	return base

# ── helpers ──────────────────────────────────────────────────────────────

func _alive_positioned(u: Dictionary) -> bool:
	if str(u.get("attached_to", "")) not in ["", "<null>"]:
		return false
	if u.get("embarked_in", null) not in [null, ""]:
		return false
	for m in u.get("models", []):
		if m.get("alive", true) and m.get("position", null) != null:
			return true
	return false

func _xy(p) -> Dictionary:
	if p == null:
		return {}
	if typeof(p) == TYPE_VECTOR2:
		return {"x": float(p.x), "y": float(p.y)}
	return {"x": float(p.get("x", 0.0)), "y": float(p.get("y", 0.0))}

func _first_pos(u: Dictionary) -> Dictionary:
	for m in u.get("models", []):
		if m.get("alive", true) and m.get("position", null) != null:
			return _xy(m.position)
	return {}

## Moves every model of `uid` in `state` by (dx, dy), writing plain {x, y}
## dictionaries; returns {model_id: {x, y}} as written.
func _shift(state: Dictionary, uid: String, dx: float, dy: float) -> Dictionary:
	var out := {}
	for m in state.units[uid].get("models", []):
		var p := _xy(m.get("position", null))
		if p.is_empty():
			continue
		var np := {"x": p.x + dx, "y": p.y + dy}
		m["position"] = np
		out[str(m.get("id", ""))] = np.duplicate()
	return out

func _units_view() -> Dictionary:
	var out := {}
	for uid in _gs.state.units:
		var u: Dictionary = _gs.state.units[uid]
		var models: Array = []
		for m in u.get("models", []):
			models.append({"alive": m.get("alive", true), "current_wounds": m.get("current_wounds", null)})
		out[str(uid)] = {"models": models}
	return out

func _counter() -> int:
	return int(RulesEngineScript.RNGService._test_seed_counter)

func _end_phase() -> void:
	if _phase != null:
		root.remove_child(_phase)
		_phase.free()
		_phase = null

## A fresh ShootingPhase over `state` (set to the Shooting phase, `active`
## the active player). The test seed is set before the Node exists, so its
## `_rng` is the counter-0 generator; `burn` more make_rng() calls follow.
func _new_phase(state: Dictionary, active: int, ai_player: int, burn: int):
	_end_phase()
	_gs.state = state.duplicate(true)
	_gs.state.meta["phase"] = 8
	_gs.state.meta["active_player"] = active
	_gs.load_from_snapshot(_gs.state.duplicate(true))
	_ai.ai_players = {1: false, 2: false}
	if ai_player > 0:
		_ai.ai_players[ai_player] = true
	_ai.enabled = ai_player > 0
	RulesEngineScript.set_test_seed(TEST_SEED)
	_phase = load("res://phases/ShootingPhase.gd").new()
	root.add_child(_phase)
	for i in range(burn):
		RulesEngineScript.make_rng()
	return _phase

func _result(res: Dictionary) -> Dictionary:
	var out := {}
	for k in res:
		if str(k) in ["phase"]:
			continue
		out[str(k)] = res[k]
	return out

# ── Throat Slittas ───────────────────────────────────────────────────────

## The "close" placement: the first of these offsets (first model relative to the
## nearest enemy unit's first model, centre to centre, px) at which no model of
## `uid` overlaps a model of another unit (Measurement.models_overlap), so the
## board shows every Kommandos base clear (a human can click them); 5.5" or 8".
const CLOSE_OFFSETS := [[220.0, 0.0], [0.0, 220.0], [0.0, -220.0], [-220.0, 0.0], [320.0, 0.0], [0.0, 320.0], [0.0, -320.0], [-320.0, 0.0]]

func _close_offset(st: Dictionary, uid: String, me: Dictionary, ep: Dictionary) -> Vector2:
	var meas = root.get_node("Measurement")
	for off in CLOSE_OFFSETS:
		var dx: float = ep.x + float(off[0]) - me.x
		var dy: float = ep.y + float(off[1]) - me.y
		var clear := true
		for m in st.units[uid].get("models", []):
			if not m.get("alive", true) or m.get("position", null) == null:
				continue
			var p := _xy(m.position)
			var moved: Dictionary = m.duplicate()
			moved["position"] = Vector2(p.x + dx, p.y + dy)
			for oid in st.units:
				if str(oid) == uid:
					continue
				for om in st.units[oid].get("models", []):
					if not om.get("alive", true) or om.get("position", null) == null:
						continue
					var o: Dictionary = om.duplicate()
					var op := _xy(om.position)
					o["position"] = Vector2(op.x, op.y)
					if meas.models_overlap(moved, o):
						clear = false
						break
				if not clear:
					break
			if not clear:
				break
		if clear:
			return Vector2(dx, dy)
	push_error("no clear close placement for %s" % uid)
	return Vector2(ep.x + 220.0 - me.x, ep.y - me.y)


func _ts_cases(base: Dictionary) -> Dictionary:
	var cases: Array = []
	var ua = root.get_node("UnitAbilityManager")
	var slittas: Array = []
	for uid in base.units:
		var u: Dictionary = base.units[uid]
		if not _alive_positioned(u):
			continue
		_gs.state = base
		if ua.has_throat_slittas_ability(str(uid)):
			slittas.append(str(uid))
	slittas.sort()
	for uid in slittas:
		var owner := int(base.units[uid].get("owner", 0))
		# The nearest enemy unit (first positioned model to first positioned model).
		var me := _first_pos(base.units[uid])
		var best := ""
		var best_d := INF
		var keys: Array = base.units.keys()
		keys.sort()
		for eid in keys:
			var e: Dictionary = base.units[eid]
			if int(e.get("owner", 0)) == owner or not _alive_positioned(e):
				continue
			var ep := _first_pos(e)
			var d := Vector2(ep.x - me.x, ep.y - me.y).length()
			if d < best_d:
				best_d = d
				best = str(eid)
		for placement in ["native", "close"]:
			var st: Dictionary = base.duplicate(true)
			var moved := {}
			if placement == "close" and best != "":
				var ep := _first_pos(st.units[best])
				# First model 5.5" (220 px) from the enemy's first model, centre to centre, clear of every base (_close_offset).
				var off := _close_offset(st, uid, me, ep)
				moved = _shift(st, uid, off.x, off.y)
			for branch in ["use", "decline", "ai"]:
				cases.append(_ts_case(st, uid, owner, placement, moved, branch))
	return {"save": TS_SAVE.get_file(), "cases": cases}

func _ts_case(st: Dictionary, uid: String, owner: int, placement: String, moved: Dictionary, branch: String) -> Dictionary:
	var rec := {"unit_id": uid, "player": owner, "placement": placement, "moved": moved, "branch": branch}
	var phase = _new_phase(st, owner, owner if branch == "ai" else 0, 0)
	rec["targets"] = phase._get_throat_slittas_targets(uid)
	if branch == "ai":
		var res: Dictionary = phase._process_shoot({"type": "SHOOT", "actor_unit_id": uid, "payload": {"assignments": []}})
		rec["ai"] = _result(res)
		rec["rng_counter"] = _counter()
		if res.get("success", false):
			_gs.apply_state_changes(res.get("changes", []))
		rec["units_that_shot"] = phase.units_that_shot.duplicate()
		rec["units"] = _units_view()
		return rec
	var sel: Dictionary = phase._process_select_shooter({"type": "SELECT_SHOOTER", "actor_unit_id": uid, "payload": {}})
	rec["select"] = _result(sel)
	rec["pending_unit"] = phase.throat_slittas_pending_unit
	rec["validations"] = [
		phase._validate_use_throat_slittas({"type": "USE_THROAT_SLITTAS"}),
		phase._validate_use_throat_slittas({"type": "USE_THROAT_SLITTAS", "actor_unit_id": "NO_SUCH_UNIT"}),
		phase._validate_decline_throat_slittas({"type": "DECLINE_THROAT_SLITTAS", "actor_unit_id": uid}),
	]
	if phase.throat_slittas_pending_unit != "":
		var a := {"type": "USE_THROAT_SLITTAS" if branch == "use" else "DECLINE_THROAT_SLITTAS", "actor_unit_id": uid}
		var res: Dictionary = phase._process_use_throat_slittas(a) if branch == "use" else phase._process_decline_throat_slittas(a)
		rec["decision"] = _result(res)
		if res.get("success", false):
			_gs.apply_state_changes(res.get("changes", []))
		rec["pending_after"] = phase.throat_slittas_pending_unit
		rec["active_shooter_after"] = phase.active_shooter_id
		rec["units_that_shot"] = phase.units_that_shot.duplicate()
	rec["rng_counter"] = _counter()
	rec["units"] = _units_view()
	return rec

# ── Big Booms ────────────────────────────────────────────────────────────

func _bb_cases(base: Dictionary) -> Dictionary:
	var cases: Array = []
	var active := int(base.meta.get("active_player", 1))
	var shooter := ""
	var keys: Array = base.units.keys()
	keys.sort()
	for uid in keys:
		var u: Dictionary = base.units[uid]
		if int(u.get("owner", 0)) == active and _alive_positioned(u):
			shooter = str(uid)
			break
	var me := _first_pos(base.units[shooter])
	var enemies: Array = []
	for eid in keys:
		var e: Dictionary = base.units[eid]
		if int(e.get("owner", 0)) != active and _alive_positioned(e):
			enemies.append(str(eid))
	enemies.sort_custom(func(a, b):
		var pa := _first_pos(base.units[a])
		var pb := _first_pos(base.units[b])
		return Vector2(pa.x - me.x, pa.y - me.y).length() < Vector2(pb.x - me.x, pb.y - me.y).length())
	var target: String = enemies[0]
	for variant in ["meta_only", "top_level"]:
		for burn in range(4):
			var st: Dictionary = base.duplicate(true)
			var u: Dictionary = st.units[shooter]
			u.meta["abilities"] = u.meta.get("abilities", []) + [{"name": "Big Booms"}]
			u.meta["weapons"] = u.meta.get("weapons", []) + [{"name": "Supa-kannon", "type": "Ranged"}]
			if variant == "top_level":
				u["abilities"] = [{"name": "Big Booms"}]
			# Two more enemy units within 3" of the target (first model 2" to either side).
			var moved := {}
			var tp := _first_pos(st.units[target])
			var side := 1.0
			for eid in enemies.slice(1, 3):
				var ep := _first_pos(st.units[eid])
				moved[eid] = _shift(st, eid, tp.x + side * 120.0 - ep.x, tp.y + 0.0 - ep.y)
				side = -side
			cases.append(_bb_case(st, shooter, active, target, variant, burn, moved))
	return {"save": TS_SAVE.get_file(), "cases": cases}

func _bb_case(st: Dictionary, shooter: String, active: int, target: String, variant: String, burn: int, moved: Dictionary) -> Dictionary:
	var rec := {"shooter": shooter, "player": active, "target": target, "variant": variant, "burn": burn, "moved": moved}
	var phase = _new_phase(st, active, 0, burn)
	phase.active_shooter_id = shooter
	var mid := str(_gs.state.units[shooter].models[0].get("id", "m1"))
	var assign := {"type": "ASSIGN_TARGET", "actor_unit_id": shooter, "payload": {"weapon_id": "supa-kannon", "target_unit_id": target, "model_ids": [mid]}}
	var res: Dictionary = phase._process_assign_target(assign)
	rec["assign"] = _result(res)
	rec["counter_after_assign"] = _counter()
	rec["pending"] = phase._big_booms_pending.duplicate(true)
	var done: Dictionary = phase._process_complete_shooting_for_unit({"type": "COMPLETE_SHOOTING_FOR_UNIT", "actor_unit_id": shooter})
	rec["complete_success"] = bool(done.get("success", false))
	rec["complete_changes"] = done.get("changes", []).duplicate(true)
	rec["rng_counter"] = _counter()
	rec["pending_after"] = phase._big_booms_pending.duplicate(true)
	if done.get("success", false):
		_gs.apply_state_changes(done.get("changes", []))
	rec["units"] = _units_view()
	return rec

# ── Hop Splat ────────────────────────────────────────────────────────────

func _hs_cases(base: Dictionary) -> Dictionary:
	var cases: Array = []
	var keys: Array = base.units.keys()
	keys.sort()
	var shooter := ""
	var active := 0
	_gs.state = base
	for uid in keys:
		var u: Dictionary = base.units[uid]
		if _alive_positioned(u) and OrkDet.ug_eligible(u):
			shooter = str(uid)
			active = int(u.get("owner", 0))
			break
	if shooter == "":
		push_error("[OrkShootingGoldens] no Unpredictable Genius shooter in %s" % HS_SAVE)
		return {"save": HS_SAVE.get_file(), "cases": []}
	var enemies: Array = []
	for eid in keys:
		var e: Dictionary = base.units[eid]
		if int(e.get("owner", 0)) != active and _alive_positioned(e):
			enemies.append(str(eid))
	var target: String = enemies[0]
	var st: Dictionary = base.duplicate(true)
	# The defender gets 0 CP: no reactive stratagem (IN AURAMITE CLAD is a
	# Custodes codex row, checklist 3.3) is offered, so the CONFIRM_TARGETS tail
	# goes on to the shooting resolution on both sides.
	st.players[str(3 - active)]["cp"] = 0
	# The board has one enemy unit on the table: two copies of the target
	# (HS_COPY_A / HS_COPY_B, recorded in `added`) give Hop Splat a choice.
	var added := {}
	for cid in ["HS_COPY_A", "HS_COPY_B"]:
		var cu: Dictionary = st.units[target].duplicate(true)
		cu["id"] = cid
		st.units[cid] = cu
		enemies.append(cid)
	var moved := {}
	var tp := _first_pos(st.units[target])
	var side := 1.0
	for eid in enemies.slice(1, 3):
		var ep := _first_pos(st.units[eid])
		moved[eid] = _shift(st, eid, tp.x + side * 120.0 - ep.x, tp.y - ep.y)
		side = -side
	var weapon_id := ""
	for w in st.units[shooter].meta.get("weapons", []):
		if str(w.get("type", "")).to_lower() == "ranged":
			weapon_id = str(w.get("name", "")).to_lower().replace(" ", "_")
			break
	var mid := str(st.units[shooter].models[0].get("id", "m1"))
	var assignment := {"weapon_id": weapon_id, "target_unit_id": target, "model_ids": [mid]}
	for cid in ["HS_COPY_A", "HS_COPY_B"]:
		added[cid] = st.units[cid].duplicate(true)
	for burn in range(10):
		for answer in ["declined", "used"]:
			cases.append(_hs_case(st, shooter, active, target, assignment, burn, answer, moved))
	return {"save": HS_SAVE.get_file(), "added_units": added, "defender_cp": 0, "cases": cases}

func _hs_case(st: Dictionary, shooter: String, active: int, target: String, assignment: Dictionary, burn: int, answer: String, moved: Dictionary) -> Dictionary:
	var rec := {"shooter": shooter, "player": active, "target": target, "assignment": assignment, "burn": burn, "answer": answer, "moved": moved}
	var phase = _new_phase(st, active, 0, burn)
	phase.active_shooter_id = shooter
	phase.pending_assignments = [assignment.duplicate(true)]
	var res: Dictionary = phase._process_confirm_targets({"type": "CONFIRM_TARGETS", "actor_unit_id": shooter, "payload": {}})
	rec["confirm"] = _result(res)
	rec["window_pending"] = phase.has_pending_stratagem_window()
	rec["window"] = phase.get_pending_stratagem_window().duplicate(true)
	rec["counter_after_confirm"] = _counter()
	if res.get("success", false):
		_gs.apply_state_changes(res.get("changes", []))
	if rec.window_pending:
		var wctx: Dictionary = phase._window_resume_ctx.duplicate(true)
		var r2: Dictionary = phase._ork11e_resume_after_hop_splat(wctx, {"used": answer == "used"})
		rec["resume_ctx"] = wctx.duplicate(true)
		rec["resume"] = _result(r2)
		if r2.get("success", false):
			_gs.apply_state_changes(r2.get("changes", []))
	rec["rng_counter"] = _counter()
	rec["units"] = _units_view()
	return rec

# ── Swift as the Eagle / GO GET 'EM! ─────────────────────────────────────

const SWIFT_IDS := ["faction_ac_guardians_of_the_throne_swift_as_the_eagle", "faction_ac_honoured_companions_swift_as_the_eagle"]

func _swift_cases(base: Dictionary) -> Dictionary:
	var cases: Array = []
	var keys: Array = base.units.keys()
	keys.sort()
	var shooter := "U_BOYZ_C"
	var active := int(base.units[shooter].owner)
	var targets: Array = []
	for uid in keys:
		var u: Dictionary = base.units[uid]
		if int(u.get("owner", 0)) != active and _alive_positioned(u):
			targets.append(str(uid))
	for gate in ["as_shipped", "forced_pending"]:
		for variant in ["plain", "battle_shocked"]:
			for burn in range(3):
				for answer in ["use", "decline"]:
					var st: Dictionary = base.duplicate(true)
					if variant == "battle_shocked":
						for t in targets:
							st.units[t].flags["battle_shocked"] = true
					cases.append(_swift_case(st, shooter, active, targets, gate, variant, burn, answer))
	return {"save": HS_SAVE.get_file(), "stratagem_ids": SWIFT_IDS, "cases": cases}

func _swift_case(st: Dictionary, shooter: String, active: int, targets: Array, gate: String, variant: String, burn: int, answer: String) -> Dictionary:
	var rec := {"shooter": shooter, "player": active, "targets": targets, "gate": gate, "variant": variant, "burn": burn, "answer": answer}
	var phase = _new_phase(st, active, 0, burn)
	var smx = root.get_node("StratagemManager")
	rec["can_use"] = []
	for sid in SWIFT_IDS:
		rec.can_use.append({"id": sid, "found": smx.find_faction_stratagem_by_name(3 - active, "SWIFT AS THE EAGLE"), "can_use": smx.can_use_stratagem(3 - active, sid)})
	phase.active_shooter_id = shooter
	var assignments: Array = []
	for t in targets:
		assignments.append({"weapon_id": "big_shoota", "target_unit_id": t, "model_ids": ["m1"]})
	phase.confirmed_assignments = assignments
	var done: Dictionary = phase._process_complete_shooting_for_unit({"type": "COMPLETE_SHOOTING_FOR_UNIT", "actor_unit_id": shooter})
	rec["complete"] = _result(done)
	rec["counter_after_complete"] = _counter()
	if done.get("success", false):
		_gs.apply_state_changes(done.get("changes", []))
	if gate == "forced_pending":
		# The prompt as _process_complete_shooting_for_unit would leave it (members only).
		phase.awaiting_swift_as_eagle = true
		phase.swift_as_eagle_pending_unit = str(targets[0])
		phase.swift_as_eagle_move_inches = 1 + burn
		phase.swift_as_eagle_pending_strat = "SWIFT AS THE EAGLE"
	rec["members"] = _swift_members(phase)
	rec["validations"] = [phase._validate_use_swift_as_the_eagle({"type": "USE_SWIFT_AS_THE_EAGLE"}), phase._validate_decline_swift_as_the_eagle({"type": "DECLINE_SWIFT_AS_THE_EAGLE"})]
	if phase.awaiting_swift_as_eagle:
		var res: Dictionary = phase._process_use_swift_as_the_eagle({"type": "USE_SWIFT_AS_THE_EAGLE"}) if answer == "use" else phase._process_decline_swift_as_the_eagle({"type": "DECLINE_SWIFT_AS_THE_EAGLE"})
		rec["decision"] = _result(res)
		if res.get("success", false):
			_gs.apply_state_changes(res.get("changes", []))
		rec["members_after"] = _swift_members(phase)
	rec["rng_counter"] = _counter()
	rec["players"] = _gs.state.players.duplicate(true)
	rec["usage"] = root.get_node("StratagemManager")._usage_history.duplicate(true)
	rec["units"] = _units_view()
	return rec

func _swift_members(phase) -> Dictionary:
	return {"awaiting_swift_as_eagle": phase.awaiting_swift_as_eagle, "swift_as_eagle_pending_unit": phase.swift_as_eagle_pending_unit,
		"swift_as_eagle_move_inches": phase.swift_as_eagle_move_inches, "swift_as_eagle_pending_strat": phase.swift_as_eagle_pending_strat}
