extends SceneTree

# Parity oracle for checklist item 2.5 (non-damage half): TransportManager and
# CharacterAttachmentManager (+ the DisembarkMove / EmergencyDisembarkMove
# templates they drive) over EVERY army in 40k/armies.
#
# Output: one JSON "script" per army that the TS test
# (web/packages/engine/test/transports-attachments.test.ts) replays step by
# step against src/rules/transports.ts + src/rules/attachments.ts:
#   {op: "reset"}                     state.units = the army's base units
#   {op: "poke", path, value}         GameState.apply_state_changes([{set}])
#                                     (test set-up: flags, positions, kills)
#   {op: "hooks", set: {...}}         codex hook values in the CURRENT state,
#                                     only those that differ from the last
#                                     "hooks" step (non-neutral values only;
#                                     "unset" lists keys back to neutral).
#                                     The TS test registers recorder
#                                     implementations that answer from this
#                                     table, so call-site wiring is checked
#                                     without porting any codex.
#   {op: "call", fn, args, out}       a query and its exact result
#   {op: "write", fn, args, touched,  a manager write (Godot mutates GameState
#        after, out?}                 in place); `after` = every touched unit
#                                     minus `meta` (asserted unchanged) after
#                                     the call. TS returns diffs; the test
#                                     applies them and compares.
#
# Base state per army: ArmyListManager.load_army_list(army, 1) and (army, 2)
# applied with apply_army_to_game_state (P2 copy re-keyed "<id>_P2"), so every
# board has same-owner and cross-owner pairs.
#
# Usage (repo root; 40k/ must be committed: refuses a dirty tree unless
# --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_transport_attach_goldens.gd -- \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-transport-attach-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-transport-attach-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-transport-attach-goldens"
const FORMAT_VERSION := 1

var _out_path := ""
var _allow_dirty := false
var _only: PackedStringArray = []
var _frames := 0
var _done := false

var _tm
var _cam
var _gs
var _meas
var _steps: Array = []
var _hooks_now: Dictionary = {}
var _n_calls := 0
var _n_writes := 0

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--armies="):
			_only = s.split("=", true, 1)[1].split(",")
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-transport-attach-goldens.json"
	print("[TransportAttachGoldens] out=%s" % _out_path)

func _process(_delta: float) -> bool:
	if _done:
		return false
	_frames += 1
	if _frames < 3:
		return false
	_done = true
	quit(_run())
	return false

# ───────────────────────────────────────────────────────────── run ──

func _run() -> int:
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[TransportAttachGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_tm = root.get_node_or_null("TransportManager")
	_cam = root.get_node_or_null("CharacterAttachmentManager")
	_gs = root.get_node_or_null("GameState")
	_meas = root.get_node_or_null("Measurement")
	var alm = root.get_node_or_null("ArmyListManager")
	if _tm == null or _cam == null or _gs == null or alm == null:
		push_error("[TransportAttachGoldens] autoloads missing")
		return 2
	var harness_edition: int = GameConstants.edition
	GameConstants.edition = 11
	var saved_state: Dictionary = _gs.state.duplicate(true)

	var names: Array = []
	var dir := DirAccess.open("res://armies")
	for f in dir.get_files():
		if f.ends_with(".json") and (_only.is_empty() or f.get_basename() in _only):
			names.append(f.get_basename())
	names.sort()

	var out := {
		"header": Lib.header("transport_attach", {"format": FORMAT, "format_version": FORMAT_VERSION}),
		"army_names": names,
		"armies": {},
	}
	for name in names:
		var st: Dictionary = saved_state.duplicate(true)
		st["units"] = {}
		st["factions"] = {}
		_gs.state = st
		var a1 = alm.load_army_list(name, 1)
		alm.apply_army_to_game_state(a1, 1)
		var a2 = alm.load_army_list(name, 2)
		alm.apply_army_to_game_state(a2, 2)
		var base: Dictionary = _gs.state.get("units", {}).duplicate(true)
		_steps = []
		_hooks_now = {}
		_army_script(base)
		out.armies[name] = {"units": base, "steps": _steps}
		print("[TransportAttachGoldens] %s: %d units, %d steps" % [name, base.size(), _steps.size()])

	_gs.state = saved_state
	GameConstants.edition = harness_edition
	out["counts"] = {"calls": _n_calls, "writes": _n_writes}
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[TransportAttachGoldens] wrote %s (%d calls, %d writes)" % [_out_path, _n_calls, _n_writes])
	return 0

# ───────────────────────────────────────────────────────── helpers ──

func _units() -> Dictionary:
	return _gs.state.get("units", {})

func _reset(base: Dictionary) -> void:
	_gs.state["units"] = base.duplicate(true)
	_steps.append({"op": "reset"})
	_probe_hooks()

func _poke(path: String, value) -> void:
	_gs.apply_state_changes([{"op": "set", "path": path, "value": _copy(value)}])
	_steps.append({"op": "poke", "path": path, "value": _copy(value)})

func _pokes_done() -> void:
	_probe_hooks()

func _call(fn: String, args: Array, out) -> void:
	_n_calls += 1
	# Deep copies: a recorded value must not alias live state that later steps mutate.
	_steps.append({"op": "call", "fn": fn, "args": _copy(args), "out": _copy(out)})

static func _copy(v):
	if v is Dictionary or v is Array:
		return v.duplicate(true)
	return v

func _sans_meta(u: Dictionary) -> Dictionary:
	var o := {}
	for k in u:
		if k != "meta":
			o[k] = u[k]
	return o

## Run a manager write and record the touched units afterwards.
func _write(fn: String, args: Array, touched: Array, callable: Callable, extra: Dictionary = {}) -> void:
	var metas := {}
	for uid in touched:
		metas[uid] = JSON.stringify(_units().get(uid, {}).get("meta", null))
	var ret = callable.call()
	var after := {}
	for uid in touched:
		var u: Dictionary = _units().get(uid, {})
		if JSON.stringify(u.get("meta", null)) != metas[uid]:
			push_error("[TransportAttachGoldens] %s changed meta of %s" % [fn, uid])
		after[uid] = _sans_meta(u).duplicate(true)
	var step := {"op": "write", "fn": fn, "args": _copy(args), "touched": touched, "after": after}
	if ret != null:
		step["out"] = _copy(ret)
	for k in extra:
		step[k] = extra[k]
	_n_writes += 1
	_steps.append(step)
	_probe_hooks()

func _is_character(u: Dictionary) -> bool:
	return "CHARACTER" in u.get("meta", {}).get("keywords", [])

func _ids_sorted() -> Array:
	var ids: Array = _units().keys()
	return ids  # insertion order (what the managers iterate)

# ───────────────────────────────────────────── codex hook probes ──

const SMCodexB := "res://scripts/codex/space_marines/SMCodexB.gd"
const SMAbilitiesA := "res://scripts/codex/space_marines/SMAbilitiesA.gd"
const SMAbilitiesB := "res://scripts/codex/space_marines/SMAbilitiesB.gd"
const SMAbilitiesC := "res://scripts/codex/space_marines/SMAbilitiesC.gd"
const SWArmyRules := "res://scripts/codex/space_wolves/SWArmyRules11e.gd"
const SWEnh := "res://scripts/codex/space_wolves/SWEnhancements11e.gd"
const OrkAb := "res://scripts/codex/orks/OrkAbilities11e.gd"
const OrkEnh := "res://scripts/codex/orks/OrkEnhancements11e.gd"
const OrkMove := "res://scripts/stratagems/ork_codex/OrkCodexMovement.gd"
const CusDet := "res://scripts/codex/custodes/CustodesDetachments.gd"
const TS_PROBE := 999999

## Every codex value the managers can ask for, in the current state, keyed
## "<hook>|<arg ids>"; only non-neutral values. Emits the delta.
func _probe_hooks() -> void:
	var now := {}
	var units := _units()
	for uid in units:
		var u: Dictionary = units[uid]
		if bool(load(SMCodexB).embark_blocked(u)):
			now["embark_blocked|" + uid] = true
		var sp := int(load(SWArmyRules).transport_space_per_model(u))
		if sp != 0:
			now["transport_space_per_model|" + uid] = sp
		var ts := int(load(OrkAb).transport_space(uid, TS_PROBE))
		if ts != TS_PROBE:
			now["transport_space|" + uid] = ts
		if u.has("transport_data"):
			var r := str(load(SMAbilitiesA).embark_block_reason(uid))
			if r != "":
				now["embark_block_reason|" + uid] = r
			if bool(load(SMAbilitiesB).transport_allows_shock_disembark(u)):
				now["transport_allows_shock_disembark|" + uid] = true
			if bool(load(OrkMove).transport_grants_assault_disembark(u)) \
					or bool(load(SMAbilitiesA).transport_grants_assault_disembark(u)) \
					or bool(load(SMAbilitiesB).transport_grants_assault_disembark(u)):
				now["transport_grants_assault_disembark|" + uid] = true
		if _is_character(u):
			var ex: Array = _cam.get_enhancement_can_lead_extras(u)
			if not ex.is_empty():
				now["leader_extras|" + uid] = ex
			if bool(load(SMAbilitiesC).leader_becomes_support(u)):
				now["leader_becomes_support|" + uid] = true
			for bid in units:
				var br := str(load(SWEnh).attach_block_reason(u, units[bid]))
				if br != "":
					now["attach_block_reason|%s|%s" % [uid, bid]] = br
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
		_steps.append({"op": "hooks", "set": _copy(set_d), "unset": unset})

## CustodesDetachments.on_unit_disembarked APPLIES its diffs and returns them:
## run it on a scratch copy of the state to learn them before the real call.
func _probe_on_unit_disembarked(unit_id: String, transport_id: String) -> Array:
	var keep: Dictionary = _gs.state
	_gs.state = keep.duplicate(true)
	var d: Array = load(CusDet).on_unit_disembarked(unit_id, transport_id)
	_gs.state = keep
	return d.duplicate(true)

# ─────────────────────────────────────────────────────── per army ──

func _army_script(base: Dictionary) -> void:
	_reset(base)
	var units := _units()
	var ids: Array = units.keys()
	var transports: Array = []
	var characters: Array = []
	for uid in ids:
		if units[uid].has("transport_data"):
			transports.append(uid)
		if _is_character(units[uid]):
			characters.append(uid)

	# ── per-unit queries on the base state
	for uid in ids:
		_unit_queries(uid)
	for tid in transports:
		_transport_queries(tid)
	_call("get_attached_unit_group", ["NOPE"], _tm.get_attached_unit_group("NOPE"))
	_call("can_embark", ["NOPE", transports[0] if transports.size() > 0 else "NOPE"], _tm.can_embark("NOPE", transports[0] if transports.size() > 0 else "NOPE"))
	_call("can_embark", [ids[0], "NOPE"], _tm.can_embark(ids[0], "NOPE"))
	_call("can_embark", [ids[0], ids[0]], _tm.can_embark(ids[0], ids[0]))
	_call("can_disembark", ["NOPE"], _tm.can_disembark("NOPE"))
	_call("can_disembark", [ids[0]], _tm.can_disembark(ids[0]))
	_call("can_attach", ["NOPE", ids[0]], _cam.can_attach("NOPE", ids[0]))
	_call("can_attach", [ids[0], "NOPE"], _cam.can_attach(ids[0], "NOPE"))

	# ── every transport x every unit (both players)
	for tid in transports:
		for uid in ids:
			_call("can_embark", [uid, tid], _tm.can_embark(uid, tid))
			_call("_get_unit_capacity_cost", [uid, tid], _tm._get_unit_capacity_cost(units[uid], units[tid]))
			var td: Dictionary = units[tid].transport_data
			_call("_has_required_keywords", [uid, td.get("capacity_keywords", [])], _tm._has_required_keywords(units[uid], td.get("capacity_keywords", [])))
			_call("_has_any_excluded_keyword", [uid, td.get("excluded_keywords", [])], _tm._has_any_excluded_keyword(units[uid], td.get("excluded_keywords", [])))
		for p in [1, 2]:
			_call("get_embarkable_units", [tid, p], _ids_of(_tm.get_embarkable_units(tid, p)))

	# ── every leader x every unit (both players)
	for cid in characters:
		for bid in ids:
			_call("can_attach", [cid, bid], _cam.can_attach(cid, bid))
	for bid in ids:
		for p in [1, 2]:
			_call("get_attachable_characters", [bid, p], _ids_of(_cam.get_attachable_characters(bid, p)))

	# ── unit-flag variants of can_embark (11e 18.02 + PURGATION PUSH-style blocks)
	_embark_flag_variants(base, transports)

	# ── attach / detach writes for every valid pairing
	_attach_scripts(base, characters, ids, transports)

	# ── embark / disembark writes for every transport x passenger set
	_embark_scripts(base, transports, ids)

	# ── placement: disembark range thresholds, transport moved, embark range
	_range_scripts(base, transports, ids)

	# ── DisembarkMove / EmergencyDisembarkMove templates
	_movetype_scripts(base, transports, ids)

	# ── misc writes and helpers
	_misc_scripts(base, transports, ids)

func _ids_of(arr: Array) -> Array:
	var o: Array = []
	for u in arr:
		o.append(str(u.get("id", "")))
	return o

func _unit_queries(uid: String) -> void:
	var u: Dictionary = _units()[uid]
	_call("get_attached_unit_group", [uid], _tm.get_attached_unit_group(uid))
	_call("get_disembark_group", [uid], _tm.get_disembark_group(uid))
	_call("is_attached_passenger", [uid], _tm.is_attached_passenger(uid))
	_call("attached_unit_keywords", [uid], _cam.attached_unit_keywords(uid))
	_call("attachment_role", [uid], _cam.attachment_role(u))
	_call("get_alive_bodyguard_model_count", [uid], _cam.get_alive_bodyguard_model_count(uid))
	_call("_get_alive_model_count", [uid], _tm._get_alive_model_count(u))
	if _is_character(u):
		_call("get_enhancement_can_lead_extras", [uid], _cam.get_enhancement_can_lead_extras(u))
	_call("can_disembark", [uid], _tm.can_disembark(uid))

func _transport_queries(tid: String) -> void:
	var t: Dictionary = _units()[tid]
	_call("has_firing_deck", [tid], _tm.has_firing_deck(tid))
	_call("get_firing_deck_capacity", [tid], _tm.get_firing_deck_capacity(tid))
	_call("get_embarked_units", [tid], _ids_of(_tm.get_embarked_units(tid)))
	_call("get_embarked_unit_ids", [tid], _tm.get_embarked_unit_ids(tid))
	_call("is_transport_with_embarked", [tid], _tm.is_transport_with_embarked(tid))
	_call("is_transport_with_embarked_units", [tid], _tm.is_transport_with_embarked_units(tid))
	_call("_get_embarked_model_count", [tid], _tm._get_embarked_model_count(tid))
	_call("_get_transport_bounding_radius_px", [tid], _tm._get_transport_bounding_radius_px(t))
	_call("_get_transport_center", [tid], _tm._get_transport_center(t))

func _first_embarkable(tid: String, owner: int) -> String:
	for uid in _units():
		var u: Dictionary = _units()[uid]
		if int(u.get("owner", 0)) != owner or u.has("transport_data"):
			continue
		if _tm.can_embark(uid, tid).valid:
			return uid
	return ""

func _embark_flag_variants(base: Dictionary, transports: Array) -> void:
	for tid in transports:
		var owner := int(_units()[tid].get("owner", 0))
		var uid := _first_embarkable(tid, owner)
		if uid == "":
			continue
		var variants := [
			["flags.set_up_this_turn", true],
			["flags.arrived_from_reserves", true],
			["flags.deep_struck", true],
			["disembarked_this_phase", true],
			["embarked_in", ""],
			["embarked_in", tid],
		]
		for v in variants:
			_reset(base)
			_poke("units.%s.%s" % [uid, v[0]], v[1])
			_pokes_done()
			_call("can_embark", [uid, tid], _tm.can_embark(uid, tid))
		# Capacity filled by other passengers: transport already holds units.
		_reset(base)
		var held: Array = []
		for oid in _units():
			if oid == uid or int(_units()[oid].get("owner", 0)) != owner or _units()[oid].has("transport_data"):
				continue
			held.append(oid)
			if held.size() >= 3:
				break
		_poke("units.%s.transport_data.embarked_units" % tid, held)
		_pokes_done()
		_call("_get_embarked_model_count", [tid], _tm._get_embarked_model_count(tid))
		_call("can_embark", [uid, tid], _tm.can_embark(uid, tid))
		_call("get_embarkable_units", [tid, owner], _ids_of(_tm.get_embarkable_units(tid, owner)))
	_reset(base)

func _attach_scripts(base: Dictionary, characters: Array, ids: Array, transports: Array) -> void:
	for cid in characters:
		for bid in ids:
			if not _cam.can_attach(cid, bid).valid:
				continue
			_reset(base)
			_write("attach_character", [cid, bid], [cid, bid], func(): _cam.attach_character(cid, bid))
			_unit_queries(cid)
			_unit_queries(bid)
			# second leader / support onto the same bodyguard (19.01 role slots)
			for c2 in characters:
				if c2 != cid:
					_call("can_attach", [c2, bid], _cam.can_attach(c2, bid))
			_call("can_attach", [cid, bid], _cam.can_attach(cid, bid))
			_call("get_attachable_characters", [bid, int(_units()[bid].get("owner", 0))], _ids_of(_cam.get_attachable_characters(bid, int(_units()[bid].get("owner", 0)))))
			# bodyguard partly / wholly destroyed
			var models: Array = _units()[bid].get("models", [])
			if models.size() > 1:
				_poke("units.%s.models.0.alive" % bid, false)
				_pokes_done()
				_write("check_bodyguard_destroyed", [bid], [cid, bid], func(): _cam.check_bodyguard_destroyed(bid))
				_call("get_alive_bodyguard_model_count", [bid], _cam.get_alive_bodyguard_model_count(bid))
			for i in range(models.size()):
				_poke("units.%s.models.%d.alive" % [bid, i], false)
			_pokes_done()
			_write("check_bodyguard_destroyed", [bid], [cid, bid], func(): _cam.check_bodyguard_destroyed(bid))
			_unit_queries(cid)
			# detach of a non-attached character is a no-op
			_write("detach_character", [cid], [cid, bid], func(): _cam.detach_character(cid))
			# explicit detach
			_reset(base)
			_write("attach_character", [cid, bid], [cid, bid], func(): _cam.attach_character(cid, bid))
			_write("detach_character", [cid], [cid, bid], func(): _cam.detach_character(cid))
	# invalid attach is a no-op write
	if characters.size() > 0:
		_reset(base)
		_write("attach_character", [characters[0], characters[0]], [characters[0]], func(): _cam.attach_character(characters[0], characters[0]))
	_reset(base)

func _ring_positions(tid: String, unit_id: String, gap_px: float, alive_only: bool) -> Array:
	# Positions around the transport hull for every model slot of the unit.
	var t: Dictionary = _units()[tid]
	var c: Vector2 = _tm._get_transport_center(t)
	var r: float = _tm._get_transport_bounding_radius_px(t)
	var u: Dictionary = _units()[unit_id]
	var out: Array = []
	var n: int = u.get("models", []).size()
	var k := 0
	for i in range(n):
		var m: Dictionary = u.models[i]
		if alive_only and not m.get("alive", true):
			continue
		var mr: float = _meas.base_radius_px(int(m.get("base_mm", 32)))
		var ang := TAU * float(k) / float(maxi(n, 1))
		out.append(c + Vector2(cos(ang), sin(ang)) * (r + mr + gap_px))
		k += 1
	return out

func _dict_positions(arr: Array) -> Array:
	var o: Array = []
	for p in arr:
		o.append({"x": p.x, "y": p.y})
	return o

func _place_transport(tid: String, pos: Vector2, rot: float) -> void:
	var models: Array = _units()[tid].get("models", [])
	for i in range(models.size()):
		_poke("units.%s.models.%d.position" % [tid, i], {"x": pos.x + 120.0 * i, "y": pos.y})
		_poke("units.%s.models.%d.rotation" % [tid, i], rot)

func _embark_scripts(base: Dictionary, transports: Array, ids: Array) -> void:
	var flag_sets := [
		{},
		{"moved": true},
		{"moved": true, "effect_mekanised_brutality": true},
		{"moved": true, "ork11e_readied_brawlers": true},
	]
	for tid in transports:
		var owner := int(_units()[tid].get("owner", 0))
		var first := true
		for uid in ids:
			if not _tm.can_embark(uid, tid).valid:
				continue
			_reset(base)
			_place_transport(tid, Vector2(800, 1200), 0.0)
			_pokes_done()
			var group: Array = _tm.get_attached_unit_group(uid)
			var touched: Array = group.duplicate()
			touched.append(tid)
			_write("embark_unit", [uid, tid], touched, func(): _tm.embark_unit(uid, tid))
			_unit_queries(uid)
			_transport_queries(tid)
			_call("can_embark", [uid, tid], _tm.can_embark(uid, tid))
			_call("get_embarkable_units", [tid, owner], _ids_of(_tm.get_embarkable_units(tid, owner)))
			var variants: Array = flag_sets if first else [{}]
			for fl in variants:
				_reset(base)
				_place_transport(tid, Vector2(800, 1200), 0.0)
				_pokes_done()
				_write("embark_unit", [uid, tid], touched, func(): _tm.embark_unit(uid, tid))
				for k in fl:
					_poke("units.%s.flags.%s" % [tid, k], fl[k])
				_pokes_done()
				_call("can_disembark", [uid], _tm.can_disembark(uid))
				var pos := _dict_positions(_ring_positions(tid, uid, 20.0, true))
				var hook_d := _probe_on_unit_disembarked(uid, tid)
				_write("disembark_unit", [uid, pos], touched, func(): _tm.disembark_unit(uid, pos), {"hook_on_unit_disembarked": hook_d})
				_unit_queries(uid)
				_transport_queries(tid)
				_call("can_embark", [uid, tid], _tm.can_embark(uid, tid))
			if first:
				# disembark with casualties: alive-order and model-indexed arrays
				var n: int = _units()[uid].get("models", []).size()
				if n > 1:
					for shape in ["alive", "indexed", "short"]:
						_reset(base)
						_place_transport(tid, Vector2(800, 1200), 0.0)
						_pokes_done()
						_write("embark_unit", [uid, tid], touched, func(): _tm.embark_unit(uid, tid))
						_poke("units.%s.models.0.alive" % uid, false)
						_pokes_done()
						var arr: Array
						if shape == "alive":
							arr = _dict_positions(_ring_positions(tid, uid, 12.0, true))
						elif shape == "indexed":
							arr = _dict_positions(_ring_positions(tid, uid, 12.0, false))
						else:
							arr = _dict_positions(_ring_positions(tid, uid, 12.0, true)).slice(0, 1)
						_call("align_disembark_positions", [uid, arr], _tm.align_disembark_positions(_units()[uid], arr))
						var hd := _probe_on_unit_disembarked(uid, tid)
						_write("disembark_unit", [uid, arr], touched, func(): _tm.disembark_unit(uid, arr), {"hook_on_unit_disembarked": hd})
				first = false
			# passenger SET: keep embarking further units in order until full
			_reset(base)
			_place_transport(tid, Vector2(800, 1200), 0.0)
			_pokes_done()
			var aboard: Array = []
			for oid in ids:
				var ce: Dictionary = _tm.can_embark(oid, tid)
				_call("can_embark", [oid, tid], ce)
				if not ce.valid:
					continue
				var g2: Array = _tm.get_attached_unit_group(oid)
				var t2: Array = g2.duplicate()
				t2.append(tid)
				_write("embark_unit", [oid, tid], t2, func(): _tm.embark_unit(oid, tid))
				aboard.append(oid)
			_transport_queries(tid)
			# then disembark them all again in reverse
			aboard.reverse()
			for oid in aboard:
				if _units()[oid].get("embarked_in", null) == null:
					continue
				var t3: Array = [oid, tid]
				var pos3 := _dict_positions(_ring_positions(tid, oid, 40.0, true))
				var h3 := _probe_on_unit_disembarked(oid, tid)
				_write("disembark_unit", [oid, pos3], t3, func(): _tm.disembark_unit(oid, pos3), {"hook_on_unit_disembarked": h3})
			_transport_queries(tid)
			break  # one passenger-set run per transport (the first eligible start)
	# Attached unit boards and leaves as one (19.03): leader + bodyguard.
	_attached_embark_scripts(base, transports, ids)
	# invalid embark / disembark are no-op writes
	if transports.size() > 0 and ids.size() > 0:
		_reset(base)
		_write("embark_unit", [transports[0], transports[0]], [transports[0]], func(): _tm.embark_unit(transports[0], transports[0]))
		_write("disembark_unit", [ids[0], []], [ids[0]], func(): _tm.disembark_unit(ids[0], []))
	_reset(base)

func _attached_embark_scripts(base: Dictionary, transports: Array, ids: Array) -> void:
	var done := 0
	for cid in ids:
		if not _is_character(_units()[cid]):
			continue
		for bid in ids:
			if done >= 4:
				return
			_reset(base)
			if not _cam.can_attach(cid, bid).valid:
				continue
			_write("attach_character", [cid, bid], [cid, bid], func(): _cam.attach_character(cid, bid))
			for tid in transports:
				var ce: Dictionary = _tm.can_embark(bid, tid)
				_call("can_embark", [bid, tid], ce)
				_call("can_embark", [cid, tid], _tm.can_embark(cid, tid))
				if not ce.valid:
					continue
				_place_transport(tid, Vector2(800, 1200), 0.0)
				_pokes_done()
				# board by handing the CHARACTER id: the whole attached unit embarks
				_write("embark_unit", [cid, tid], [bid, cid, tid], func(): _tm.embark_unit(cid, tid))
				_call("get_disembark_group", [cid], _tm.get_disembark_group(cid))
				_call("get_disembark_group", [bid], _tm.get_disembark_group(bid))
				_call("get_embarkable_units", [tid, int(_units()[tid].get("owner", 0))], _ids_of(_tm.get_embarkable_units(tid, int(_units()[tid].get("owner", 0)))))
				for gid in _tm.get_disembark_group(bid):
					var p := _dict_positions(_ring_positions(tid, gid, 30.0 if gid == bid else 90.0, true))
					var h := _probe_on_unit_disembarked(gid, tid)
					_write("disembark_unit", [gid, p], [gid, tid], func(): _tm.disembark_unit(gid, p), {"hook_on_unit_disembarked": h})
				# a leader left aboard (drifted save): group excludes it
				_reset(base)
				_write("attach_character", [cid, bid], [cid, bid], func(): _cam.attach_character(cid, bid))
				_place_transport(tid, Vector2(800, 1200), 0.0)
				_pokes_done()
				_write("embark_unit", [bid, tid], [bid, cid, tid], func(): _tm.embark_unit(bid, tid))
				_poke("units.%s.embarked_in" % cid, null)
				_pokes_done()
				_call("get_disembark_group", [bid], _tm.get_disembark_group(bid))
				_call("get_disembark_group", [cid], _tm.get_disembark_group(cid))
				done += 1
				break

const GAPS_IN := [-0.25, 0.0, 1.0, 1.73, 1.74, 2.0, 2.9, 3.0, 3.01, 4.0, 4.73, 4.74, 5.9, 6.01]
const DIRS := 8
var _seen_range_pairs := {}  # "<hull shape>#<passenger shape>" over ALL armies

func _shape_key(m: Dictionary) -> String:
	return "%s|%s|%s" % [str(m.get("base_type", "circular")), str(m.get("base_mm", 32)), JSON.stringify(m.get("base_dimensions", {}))]

func _range_scripts(base: Dictionary, transports: Array, ids: Array) -> void:
	# Distinct transport hull shapes x distinct passenger model shapes.
	var seen_t := {}
	var shapes := {}  # key -> [unit_id, model_index]
	for uid in ids:
		var ms: Array = _units()[uid].get("models", [])
		for i in range(ms.size()):
			var k := _shape_key(ms[i])
			if not shapes.has(k):
				shapes[k] = [uid, i]
	for tid in transports:
		var tk := _shape_key(_units()[tid].models[0]) if _units()[tid].get("models", []).size() > 0 else "none"
		if seen_t.has(tk):
			continue
		seen_t[tk] = true
		# transport at rest, then after it moved (new position + rotation)
		for placement in [[Vector2(800, 1200), 0.0], [Vector2(1013.5, 707.25), 0.9], [Vector2(400, 300), -2.35]]:
			_reset(base)
			var models: Array = _units()[tid].get("models", [])
			_poke("units.%s.models.0.position" % tid, {"x": placement[0].x, "y": placement[0].y})
			_poke("units.%s.models.0.rotation" % tid, placement[1])
			_pokes_done()
			var t: Dictionary = _units()[tid]
			var tm0: Dictionary = t.models[0]
			_call("_get_transport_center", [tid], _tm._get_transport_center(t))
			_call("_get_transport_bounding_radius_px", [tid], _tm._get_transport_bounding_radius_px(t))
			for sk in shapes:
				var pair_key: String = tk + "#" + sk + "#" + str(placement)
				if _seen_range_pairs.has(pair_key):
					continue
				_seen_range_pairs[pair_key] = true
				var src: Array = shapes[sk]
				var model: Dictionary = _units()[src[0]].models[src[1]].duplicate(true)
				for d in range(DIRS):
					var ang := TAU * float(d) / float(DIRS) + 0.1
					var dir := Vector2(cos(ang), sin(ang))
					# hull edge along the ray, then outwards by the gap (base radius approx)
					var far_pt: Vector2 = placement[0] + dir * 2000.0
					var shape = _meas.create_base_shape(tm0)
					var edge: Vector2 = shape.get_edge_point(placement[0], far_pt, placement[0], float(placement[1]))
					var mr: float = _meas.base_radius_px(int(model.get("base_mm", 32)))
					for g in GAPS_IN:
						var pos: Vector2 = edge + dir * (mr + _meas.inches_to_px(g))
						# the model is passed by reference: [unit id, model index, rotation]
						var m2 := model.duplicate(true)
						m2["rotation"] = ang
						var mref := [src[0], src[1], ang]
						_call("is_position_within_disembark_range", [{"x": pos.x, "y": pos.y}, mref, tid, 3.0], _tm.is_position_within_disembark_range(pos, m2, t, 3.0))
						if g >= 3.0:
							_call("is_position_within_disembark_range", [{"x": pos.x, "y": pos.y}, mref, tid, 6.0], _tm.is_position_within_disembark_range(pos, m2, t, 6.0))
						var placed := m2.duplicate(true)
						placed["position"] = {"x": pos.x, "y": pos.y}
						_call("is_model_within_embark_range", [{"x": pos.x, "y": pos.y}, mref, tid, 3.0], _tm.is_model_within_embark_range(placed, t))
		# unit-level embark range: one unit ringed at several gaps
		var owner := int(_units()[tid].get("owner", 0))
		_reset(base)
		_place_transport(tid, Vector2(800, 1200), 0.4)
		_pokes_done()
		var uid := _first_embarkable(tid, owner)
		if uid == "":
			continue
		for g in [0.5, 2.0, 2.99, 3.0, 3.01, 3.5, 8.0]:
			var ring := _ring_positions(tid, uid, _meas.inches_to_px(g), false)
			for i in range(ring.size()):
				_poke("units.%s.models.%d.position" % [uid, i], {"x": ring[i].x, "y": ring[i].y})
			_pokes_done()
			_call("is_unit_within_embark_range", [uid, tid, 3.0], _tm.is_unit_within_embark_range(_units()[uid], _units()[tid]))
		# dead / unplaced models are skipped
		_poke("units.%s.models.0.alive" % uid, false)
		_poke("units.%s.models.0.position" % uid, {"x": 9000.0, "y": 9000.0})
		_pokes_done()
		_call("is_unit_within_embark_range", [uid, tid, 3.0], _tm.is_unit_within_embark_range(_units()[uid], _units()[tid]))
	_reset(base)

func _movetype_scripts(base: Dictionary, transports: Array, ids: Array) -> void:
	var dis = MoveTypes.get_type("disembark")
	var em = MoveTypes.get_type("emergency_disembark")
	var tflags := [{}, {"moved_this_phase": true}, {"advanced": true}, {"moved_this_phase": true, "advanced": true},
		{"fell_back": true}, {"moved": true}]
	for tid in transports:
		var owner := int(_units()[tid].get("owner", 0))
		var uid := _first_embarkable(tid, owner)
		if uid == "":
			continue
		for fl in tflags:
			for unit_flag in [false, true]:
				for placed in [true, false]:
					_reset(base)
					if placed:
						_place_transport(tid, Vector2(800, 1200), 0.0)
					_pokes_done()
					var group: Array = _tm.get_attached_unit_group(uid)
					var touched: Array = group.duplicate()
					touched.append(tid)
					_write("embark_unit", [uid, tid], touched, func(): _tm.embark_unit(uid, tid))
					for k in fl:
						_poke("units.%s.flags.%s" % [tid, k], fl[k])
					if unit_flag:
						_poke("units.%s.flags.embarked_this_phase" % uid, true)
					_pokes_done()
					var b: Dictionary = _gs.state
					_call("disembark.eligible", [uid], dis.eligible(uid, b))
					for ctxv in [{}, {"can_setup_tactical": false}]:
						_call("disembark.select_mode", [uid, ctxv], dis.select_mode(uid, b, ctxv))
					_call("emergency_disembark.eligible", [uid], em.eligible(uid, b))
		# not embarked / unknown unit
		_reset(base)
		_call("disembark.eligible", [uid], dis.eligible(uid, _gs.state))
		_call("disembark.eligible", ["NOPE"], dis.eligible("NOPE", _gs.state))
		_call("emergency_disembark.eligible", [uid], em.eligible(uid, _gs.state))
		_poke("units.%s.embarked_in" % uid, "")
		_pokes_done()
		_call("disembark.eligible", [uid], dis.eligible(uid, _gs.state))
		_call("emergency_disembark.eligible", [uid], em.eligible(uid, _gs.state))
		_poke("units.%s.embarked_in" % uid, "GHOST")
		_pokes_done()
		_call("disembark.eligible", [uid], dis.eligible(uid, _gs.state))
		_call("disembark.select_mode", [uid, {}], dis.select_mode(uid, _gs.state, {}))
		break  # templates are transport-independent beyond the hooks; one per army
	for mode in ["rapid", "tactical", "combat", "assault", ""]:
		_call("disembark.setup_distance_inches", [{"mode": mode}], dis.setup_distance_inches({"mode": mode}))
		_call("disembark.after_moving_effects", ["U_X", {"mode": mode}], dis.after_moving_effects("U_X", {"mode": mode}))
	_call("disembark.mode_ids", [], dis.mode_ids())
	_call("emergency_disembark.setup_distance_inches", [{}], em.setup_distance_inches({}))
	_call("emergency_disembark.after_moving_effects", ["U_X", {}], em.after_moving_effects("U_X", {}))
	_reset(base)

func _misc_scripts(base: Dictionary, transports: Array, ids: Array) -> void:
	# reset_disembark_flags
	_reset(base)
	var touched: Array = []
	for i in range(mini(3, ids.size())):
		_poke("units.%s.disembarked_this_phase" % ids[i], true)
		touched.append(ids[i])
	if ids.size() > 3:
		_poke("units.%s.disembarked_this_phase" % ids[3], false)
		touched.append(ids[3])
	_pokes_done()
	_write("reset_disembark_flags", [], touched, func(): _tm.reset_disembark_flags())
	_write("reset_disembark_flags", [], touched, func(): _tm.reset_disembark_flags())
	# model transport slots (MA-24 model_profiles)
	for uid in ids:
		var u: Dictionary = _units()[uid]
		var ms: Array = u.get("models", [])
		if ms.size() > 0:
			_call("_get_model_transport_slots", [uid, 0], _tm._get_model_transport_slots(u, ms[0]))
	_reset(base)
