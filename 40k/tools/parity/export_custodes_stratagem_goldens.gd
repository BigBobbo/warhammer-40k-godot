extends SceneTree

# Parity oracle for checklist item 3.3 (Custodes codex stratagems, session Z4):
# CustodesCodex11e.gd + its four group scripts called DIRECTLY (no
# StratagemManager in between) over real game states, recording what the TS
# port (web/packages/engine/src/codex/custodes/stratagems/) must reproduce:
#
#   eligible   CustodesCodex11e.eligible_targets(strat, p, window, ctx) for every
#              Custodes codex row x every generated window ctx (non-empty only;
#              the TS test checks the rest are empty)
#   validate   validate(strat, p, target, ctx): every own unit + "" with {}, and
#              the windowed checks (self windows: the ctx unit; other windows:
#              every own unit) -> interned reasons
#   ai         ai_score of every eligible target
#   apply      apply(strat, target, ctx + window_id [+ variant / secondary]) for
#              every eligible target: diffs, follow-up, the RNG counter
#              before / after (RNGService.test_mode_seed, the shared counter),
#              MissionManager sticky / control and UnitAbilityManager once-per-
#              battle state after (Godot writes them in place)
#   clear      after the apply diffs: clear(strat, target), the units whose
#              flags changed and their flags after (Godot erases in place)
#   hooks      (first apply of each stratagem per sample) the engine hooks over
#              the target's Attached unit x the 3 nearest enemy units, both
#              directions: modify_ap, apply_hit_bits (+ ledger), apply_wound_bits,
#              bonus attacks, strength bonus, lethal hits, BS worsening, PRIME
#              TARGET availability, snap block, charge modifier, grants, pile-in,
#              consolidation override, fod_roll, restrict_fight_candidates,
#              on_unit_has_attacked (flags after), roll_charge_dice, PRIME TARGET
#              auto re-rolls, NO ESCAPE resolve_reactive_charge (follow-ups)
#
# Samples: the given .w40ksave fixtures (--saves=, tests/saves/cus11e_*: the
# Godot Custodes tests' own boards) and phase events of the given replay bundles (every --stride-th event in
# the Command..Fight phases), each in two variants: "base" (the state as
# recorded) and "kw" (pokes: every unit gets the keywords the Custodes
# stratagems test, plus advanced / fell_back / arrived_from_reserves flags), so
# every detachment's stratagems are reached. The TS test rebuilds each state
# with the bundle's diff replay (test/support/stratagem-goldens.ts walkBundle)
# and applies the same pokes.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty). The committed
# golden = one run per source (in parallel), merged:
#   export PATH="$HOME/bin:$PATH"; R=$PWD/web/packages/engine/test/fixtures/replay; S=$PWD/40k/tests/saves
#   godot --headless --path 40k -s tools/parity/export_custodes_stratagem_goldens.gd -- \
#       --saves=$S/cus11e_c3_custodes_active.w40ksave,$S/cus11e_c5_active.w40ksave,...(the ten cus11e_*) --out=/tmp/c0.json
#   godot ... -- --bundles=$R/g11_cvc_take_and_hold_mirror_2_4011.json.gz --stride=7 --out=/tmp/c1.json
#   (same for g13_cvc_take_and_hold_vs_priority_assets_2_4013 -> c2, g03_cvo_disruption_vs_purge_the_foe_2_4003 -> c3)
#   python3 40k/tools/parity/merge_custodes_stratagem_goldens.py /tmp/all.json /tmp/c0.json /tmp/c1.json /tmp/c2.json /tmp/c3.json
#   gzip -9 -n -c /tmp/all.json > web/packages/engine/test/fixtures/godot-custodes-stratagem-goldens.json.gz
# --stride must be coprime with 6 (a battle round is 6 phase events), or every
# sample lands in the same phase.
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-custodes-stratagem-goldens"
const FORMAT_VERSION := 1
const TEST_SEED := 4242

const SELF_WINDOWS := ["unit_selected_to_fight", "unit_selected_to_pile_in", "unit_selected_to_consolidate",
	"unit_selected_to_shoot", "unit_ended_advance_move", "unit_declares_charge", "unit_selected_to_ingress",
	"unit_destroyed"]
const PLAIN_WINDOWS := ["fight_phase_start", "enemy_has_fought", "movement_phase_end", "charge_phase_start",
	"charge_phase_end", "phase_end"]
const KW_POKE := ["VIGILATOR SQUAD", "PROSECUTOR SQUAD", "WITCHSEEKER SQUAD", "GRAV-ASSAULT", "TRUSTED SENTINEL",
	"DREADNOUGHT", "MOUNTED", "TERMINATOR"]
const MAX_APPLIES_PER_STRAT := 4
const PANEL := ["unleash-the-lions-lions-of-the-emperor", "gilded-champion-auric-champions", "honoured-interred-might-of-the-moritoi"]
const GRANTS := ["advance_and_charge", "advance_and_shoot", "fall_back_and_shoot", "fall_back_and_charge"]

var _out_path := ""
var _bundles: PackedStringArray = []
var _saves: PackedStringArray = []
var _stride := 5
var _allow_dirty := false
var _frames := 0
var _done := false

var CX  # CustodesCodex11e.gd, loaded at run time (its dependencies name autoloads)
var _gs
var _sm
var _re
var _mm
var _uam
var _reasons: Array = [""]
var _reason_ix: Dictionary = {"": 0}
var _strats: Array = []
var _snap_mm: Dictionary = {}
var _snap_uam: Dictionary = {}

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--bundles="):
			_bundles = s.split("=", true, 1)[1].split(",", false)
		elif s.begins_with("--saves="):
			_saves = s.split("=", true, 1)[1].split(",", false)
		elif s.begins_with("--stride="):
			_stride = int(s.split("=", true, 1)[1])
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-custodes-stratagem-goldens.json"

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
		push_error("[CusStratGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_sm = root.get_node("StratagemManager")
	_re = root.get_node("RulesEngine")
	_mm = root.get_node("MissionManager")
	_uam = root.get_node("UnitAbilityManager")
	CX = load("res://scripts/codex/custodes/CustodesCodex11e.gd")
	GameConstants.edition = 11
	_re.RNGService.test_mode_seed = TEST_SEED
	_re.RNGService._test_seed_counter = 0
	var out := {
		"header": Lib.header("custodes_stratagems", {"format": FORMAT, "format_version": FORMAT_VERSION}),
		"test_seed": TEST_SEED,
		"kw_poke": KW_POKE,
		"strats": [],
		"samples": [],
	}
	var t0 := Time.get_ticks_msec()
	for path in _bundles:
		var b = _read_gz_json(path)
		if not b is Dictionary:
			push_error("[CusStratGoldens] cannot read %s" % path)
			return 2
		var n := _bundle(b, path.get_file(), out.samples)
		print("[CusStratGoldens] %s: %d samples (%d ms)" % [path.get_file(), n, Time.get_ticks_msec() - t0])
	for path in _saves:
		var st: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(path))
		if st.is_empty():
			push_error("[CusStratGoldens] cannot deserialize %s" % path)
			return 2
		_gs.state = st
		var at := {"file": "save:" + path.get_file(), "actions": -1, "events": -1, "phase": int(st.meta.phase)}
		for variant in ["base", "kw"]:
			out.samples.append(_sample(at, variant))
		print("[CusStratGoldens] %s: 2 samples (%d ms)" % [path.get_file(), Time.get_ticks_msec() - t0])
	out["strats"] = _strats
	out["reasons"] = _reasons
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[CusStratGoldens] wrote %s (%d samples, %d reasons)" % [_out_path, out.samples.size(), _reasons.size()])
	return 0

# ───────────────────────────────────────────────────── bundle replay ──

func _bundle(b: Dictionary, file: String, samples: Array) -> int:
	_gs.state = b.get("initial_snapshot", {}).duplicate(true)
	var actions: Array = b.get("actions", [])
	var events: Array = b.get("phase_events", [])
	var ai := 0
	var ei := 0
	var n := 0
	while true:
		if ei < events.size() and int(events[ei].get("after_action_index", -2)) == ai - 1:
			_gs.state = _apply(_gs.state, events[ei].get("state_diffs", []))
			ei += 1
			var ph := int(_gs.state.meta.phase)
			if ph >= 6 and ph <= 10 and (ei % _stride) == 0:
				var at := {"file": file, "actions": ai, "events": ei, "phase": ph}
				for variant in ["base", "kw"]:
					samples.append(_sample(at, variant))
					n += 1
			continue
		if ai >= actions.size():
			break
		var a: Dictionary = actions[ai]
		_gs.state = _apply(_gs.state, a.get("action", {}).get("_replay_diffs", []))
		_gs.state = _apply(_gs.state, a.get("unrecorded_diffs", []))
		ai += 1
	return n

func _apply(st: Dictionary, diffs) -> Dictionary:
	if not diffs is Array or diffs.is_empty():
		return st
	_gs.state = st
	_gs.apply_state_changes(diffs)
	return _gs.state

# ─────────────────────────────────────────────────────────── sample ──

## Load `st` + pokes as a save load does, then reset what the state does not carry.
func _load(st: Dictionary, pokes: Array) -> void:
	# Pokes go into the snapshot first, so the managers load them too.
	_gs.state = st.duplicate(true)
	if not pokes.is_empty():
		_gs.apply_state_changes(pokes.duplicate(true))
	_gs.load_from_snapshot(_gs.state.duplicate(true))
	# UnitAbilityManager ledgers that are not in the save (TS: state.unit_ability_ledgers absent = empty).
	_uam._once_per_battle_order = []
	_uam._gilded_champion_block = {}

func _pokes(variant: String, st: Dictionary) -> Array:
	var out: Array = []
	if variant != "kw":
		return out
	var ids: Array = st.get("units", {}).keys()
	ids.sort()
	var k := 0
	for uid in ids:
		var u: Dictionary = st.units[uid]
		var kws: Array = u.get("meta", {}).get("keywords", []).duplicate()
		for kw in KW_POKE:
			if not kw in kws:
				kws.append(kw)
		out.append({"op": "set", "path": "units.%s.meta.keywords" % uid, "value": kws})
		if k % 3 == 0:
			out.append({"op": "set", "path": "units.%s.flags.advanced" % uid, "value": true})
		if k % 3 == 1:
			out.append({"op": "set", "path": "units.%s.flags.fell_back" % uid, "value": true})
		if k % 4 == 2:
			out.append({"op": "set", "path": "units.%s.flags.arrived_from_reserves" % uid, "value": true})
		if "CHARACTER" in kws and k % 2 == 0:
			out.append({"op": "set", "path": "unit_ability_manager.once_per_battle_used.%s:Test Once Ability" % uid, "value": true})
		elif "CHARACTER" in kws:
			out.append({"op": "set", "path": "units.%s.flags.moment_shackle_used" % uid, "value": true})
		k += 1
	return out

func _sample(at: Dictionary, variant: String) -> Dictionary:
	var saved: Dictionary = _gs.state.duplicate(true)
	var pokes := _pokes(variant, saved)
	_load(saved, pokes)
	var loaded: Dictionary = _gs.state.duplicate(true)
	var s := {"at": at, "variant": variant, "pokes": pokes, "players": {}}
	for p in [1, 2]:
		s.players[str(p)] = _player(p, loaded, pokes, saved)
	_gs.state = saved
	return s

func _own_units(p: int) -> Array:
	var ids: Array = []
	for uid in _gs.state.get("units", {}):
		if int(_gs.state.units[uid].get("owner", 0)) == p:
			ids.append(str(uid))
	ids.sort()
	return ids

func _enemy_units(p: int) -> Array:
	var ids: Array = []
	for uid in _gs.state.get("units", {}):
		var o := int(_gs.state.units[uid].get("owner", 0))
		if o != p and o != 0:
			ids.append(str(uid))
	ids.sort()
	return ids

func _ctxs(p: int) -> Array:
	var own := _own_units(p)
	var enemies := _enemy_units(p)
	var out: Array = []
	for w in SELF_WINDOWS:
		for u in own:
			out.append({"w": w, "ctx": {"unit_id": u}})
	for mt in ["normal", "advance", "fall_back"]:
		for u in own:
			out.append({"w": "unit_selected_to_move", "ctx": {"unit_id": u, "move_type": mt}})
	var hit: Array = []
	for e in enemies:
		if CX.Common.is_alive(_gs.state.units[e]):
			hit.append(e)
	for u in own:
		out.append({"w": "unit_has_shot", "ctx": {"unit_id": u, "hit_unit_ids": hit}})
	for w in ["enemy_targets_unit_shooting", "enemy_targets_unit_fight"]:
		for u in own:
			out.append({"w": w, "ctx": {"target_unit_ids": [u], "attacker_unit_id": enemies[0] if not enemies.is_empty() else ""}})
	var snap := {}
	for u in own:
		var eng: Array = CX.Common.engaged_enemy_ids(u)
		if not eng.is_empty():
			snap[u] = eng
	for e in enemies:
		for mt in ["fall_back", "normal"]:
			out.append({"w": "enemy_ended_move", "ctx": {"enemy_unit_id": e, "move_type": mt, "engagement_at_phase_start": snap}})
	for w in PLAIN_WINDOWS:
		out.append({"w": w, "ctx": {}})
	return out

func _strat_rows() -> Array:
	if not _strats.is_empty():
		return _strats
	# Every Custodes row of Stratagems.csv (all detachments), as the loader parses it.
	var by_csv := {}
	var loader = _sm._faction_loader
	var all: Dictionary = loader.load_all_faction_stratagems("Adeptus Custodes")
	for det in all:
		for st in all[det]:
			if CX.handles(st):
				by_csv[str(st.get("csv_id", ""))] = st
	for csv in CX.all_registered_ids():
		var st: Dictionary = by_csv.get(csv, {"csv_id": csv, "name": csv.to_upper(), "cp_cost": 1,
			"effects": [{"type": "custom:custodes11e"}], "timing": {"windows": []}})
		_strats.append({"id": str(st.get("id", csv)), "csv_id": csv, "name": str(st.get("name", "")), "cp_cost": st.get("cp_cost", 1),
			"effects": [{"type": "custom:custodes11e"}], "timing": {"windows": st.get("timing", {}).get("windows", [])},
			"synthesized": not by_csv.has(csv)})
	return _strats

func _player(p: int, loaded: Dictionary, pokes: Array, saved: Dictionary) -> Dictionary:
	var strats := _strat_rows()
	var ctxs := _ctxs(p)
	var own := _own_units(p)
	var eligible: Array = []
	var validate: Array = []
	var ai: Array = []
	var applies: Array = []
	var hooked := {}
	var napplied := {}
	_snap_mm = _mm.get_state_for_save().duplicate(true)
	_snap_uam = _uam.get_state_for_save().duplicate(true)
	for si in strats.size():
		var st: Dictionary = strats[si]
		var row: Array = []
		for t in [""] + own:
			row.append(_reason(str(CX.validate(st, p, t, {}).get("reason", ""))))
		validate.append({"s": si, "ctx": -1, "targets": [""] + own, "reasons": row})
		for ci in ctxs.size():
			var c: Dictionary = ctxs[ci]
			var wctx: Dictionary = c.ctx.duplicate(true)
			wctx["window_id"] = c.w
			if c.w in st.timing.windows:
				var targets: Array = [str(c.ctx.get("unit_id", ""))] if c.w in SELF_WINDOWS or c.w == "unit_selected_to_move" or c.w == "unit_has_shot" else own
				var vr: Array = []
				for t in targets:
					vr.append(_reason(str(CX.validate(st, p, t, wctx).get("reason", ""))))
				validate.append({"s": si, "ctx": ci, "targets": targets, "reasons": vr})
			var el: Array = CX.eligible_targets(st, p, str(c.w), c.ctx.duplicate(true))
			if el.is_empty():
				continue
			eligible.append({"s": si, "ctx": ci, "targets": el})
			for e in el:
				var tid := str(e.get("unit_id", ""))
				ai.append({"s": si, "ctx": ci, "t": tid, "kind": CX.ai_kind(st), "score": CX.ai_score(st, p, tid, str(c.w), c.ctx.duplicate(true))})
				for actx in _apply_ctxs(wctx, e):
					if int(napplied.get(si, 0)) >= MAX_APPLIES_PER_STRAT:
						break
					napplied[si] = int(napplied.get(si, 0)) + 1
					applies.append(_apply_one(si, st, ci, tid, actx, loaded, pokes, saved, not hooked.has(si)))
					hooked[si] = true
	# Panel stratagems (no window): every own unit the probe accepts.
	for si in strats.size():
		var stp: Dictionary = strats[si]
		if not str(stp.csv_id) in PANEL:
			continue
		for t in own:
			# The AI's proactive faction-stratagem scorer asks every panel stratagem (no window).
			ai.append({"s": si, "ctx": -1, "t": t, "kind": CX.ai_kind(stp), "score": CX.ai_score(stp, p, t, "", {})})
		for t in own:
			if int(napplied.get(si, 0)) >= MAX_APPLIES_PER_STRAT:
				break
			if not bool(CX.validate(stp, p, t, {}).get("ok", false)):
				continue
			napplied[si] = int(napplied.get(si, 0)) + 1
			applies.append(_apply_one(si, stp, -1, t, {}, loaded, pokes, saved, not hooked.has(si)))
			hooked[si] = true
	_restore(loaded)
	return {"ctxs": ctxs, "eligible": eligible, "validate": validate, "ai": ai, "applies": applies}

func _apply_ctxs(wctx: Dictionary, entry: Dictionary) -> Array:
	var out: Array = []
	if entry.has("variants"):
		for v in entry.variants:
			var c: Dictionary = wctx.duplicate(true)
			c["variant_id"] = str(v.id)
			out.append(c)
	elif entry.has("secondary"):
		out.append(wctx.duplicate(true))
		for o in entry.secondary.get("options", []):
			var c2: Dictionary = wctx.duplicate(true)
			c2["secondary_id"] = str(o.id)
			out.append(c2)
	else:
		out.append(wctx.duplicate(true))
	return out

func _flags_map() -> Dictionary:
	var out := {}
	for uid in _gs.state.get("units", {}):
		out[str(uid)] = _gs.state.units[uid].get("flags", {}).duplicate(true)
	return out

func _flag_changes(before: Dictionary) -> Dictionary:
	var out := {}
	for uid in _gs.state.get("units", {}):
		var f: Dictionary = _gs.state.units[uid].get("flags", {})
		if not before.has(str(uid)) or JSON.stringify(before[str(uid)]) != JSON.stringify(f):
			out[str(uid)] = f.duplicate(true)
	return out

func _counter() -> int:
	return int(_re.RNGService._test_seed_counter)

## Back to the loaded sample state: GameState + the two managers an apply writes in place.
func _restore(loaded: Dictionary) -> void:
	_gs.state = loaded.duplicate(true)
	_mm.load_state(_snap_mm.duplicate(true))
	_uam.load_state(_snap_uam.duplicate(true))
	_uam._once_per_battle_order = []
	_uam._gilded_champion_block = {}

func _apply_one(si: int, st: Dictionary, ci: int, tid: String, actx: Dictionary, loaded: Dictionary, pokes: Array, saved: Dictionary, with_hooks: bool) -> Dictionary:
	_restore(loaded)
	var rec := {"s": si, "ctx": ci, "t": tid, "actx": actx, "cp_cost": CX.cp_cost_for(st, actx), "label": CX.variant_label(st, str(actx.get("variant_id", "")))}
	rec["counter_before"] = _counter()
	var r = CX.apply(st, tid, actx.duplicate(true))
	rec["counter_after"] = _counter()
	var diffs: Array = []
	var followup := {}
	if r is Dictionary:
		diffs = r.get("diffs", [])
		followup = r.get("followup", {})
	elif r is Array:
		diffs = r
	rec["diffs"] = diffs
	rec["followup"] = followup
	var mmd: Dictionary = _mm.get_state_for_save()
	rec["mm"] = {"objective_control_state": mmd.get("objective_control_state", {}), "sticky_objectives": mmd.get("sticky_objectives", {})}
	rec["uam"] = {"once_per_battle_used": _uam._once_per_battle_used.duplicate(true), "once_per_battle_order": _uam._once_per_battle_order.duplicate(true)}
	# Follow-ups the dispatcher itself resolves (NO ESCAPE).
	if str(followup.get("type", "")) == "cus11e_reactive_charge":
		var c0 := _counter()
		var rc: Dictionary = CX.resolve_reactive_charge(int(_gs.state.units[tid].get("owner", 0)) if _gs.state.units.has(tid) else 0, followup)
		rec["reactive_charge"] = {"counter_before": c0, "counter_after": _counter(), "result": rc}
	elif str(followup.get("type", "")) == "cus11e_shoot":
		rec["forced_shoot"] = CX.forced_shoot_assignments(str(followup.get("unit_id", "")), str(followup.get("forced_target_id", "")))
	# The effect in place, then its expiry.
	_gs.apply_state_changes(diffs.duplicate(true))
	if with_hooks:
		rec["hooks"] = _hooks(tid)
	var before := _flags_map()
	CX.clear(st, tid)
	rec["clear_flags"] = _flag_changes(before)
	_restore(loaded)
	return rec

func _heads_near(uid: String, n: int) -> Array:
	var p := int(_gs.state.units.get(uid, {}).get("owner", 0))
	var pairs: Array = []
	for eid in CX.Common.enemy_heads(p):
		pairs.append([CX.Common.group_distance_inches(uid, str(eid)), str(eid)])
	pairs.sort_custom(func(a, b): return float(a[0]) < float(b[0]) or (float(a[0]) == float(b[0]) and str(a[1]) < str(b[1])))
	var out: Array = []
	for pr in pairs:
		if out.size() >= n:
			break
		out.append(pr[1])
	return out

func _hooks(tid: String) -> Dictionary:
	var out := {}
	if not _gs.state.units.has(tid):
		return out
	var head = CX.Common.head_id(tid)
	var group: Array = CX.Common.attached_group_ids(head)
	var enemies := _heads_near(head, 3)
	var p := int(_gs.state.units[head].get("owner", 0))
	var pairs: Array = []
	for a in group:
		for e in enemies:
			pairs.append([str(a), str(e)])
			pairs.append([str(e), str(a)])
	var rows: Array = []
	for pr in pairs:
		var x: Dictionary = _gs.state.units[pr[0]]
		var y: Dictionary = _gs.state.units[pr[1]]
		var row := {"a": pr[0], "t": pr[1]}
		row["ap"] = [CX.modify_ap(0, x, y), CX.modify_ap(-1, x, y), CX.modify_ap(-2, x, y), CX.modify_ap(1, x, y)]
		var hl: Array = []
		var hr: Array = []
		row["hit_melee"] = CX.apply_hit_bits(0, x, y, true, _gs.state, hl)
		row["hit_ranged"] = CX.apply_hit_bits(0, x, y, false, _gs.state, hr)
		row["hit_ledgers"] = [hl, hr]
		var wl: Array = []
		var wl2: Array = []
		row["wound"] = [CX.apply_wound_bits(0, x, y, true, 4, 0, wl), CX.apply_wound_bits(0, x, y, true, 4, 9, wl2), CX.apply_wound_bits(0, x, y, false, 4, 9, [])]
		row["wound_ledgers"] = [wl, wl2]
		row["bonus"] = [CX.bonus_attacks_per_model(x, y, {}, true, false), CX.bonus_attacks_per_model(x, y, {}, false, false), CX.bonus_attacks_per_model(x, y, {}, false, true)]
		row["strength"] = CX.ranged_strength_bonus(x, y, _gs.state)
		row["lethal"] = CX.melee_lethal_hits(x, y)
		row["ignores_bs"] = [CX.ignores_bs_worsening(x, false), CX.ignores_bs_worsening(x, true)]
		row["single"] = [CX.single_reroll_available(x, "hit"), CX.single_reroll_available(x, "wound"), CX.single_reroll_available(x, "damage")]
		row["snap_block"] = CX.blocks_snap_shooting_at(y)
		row["charge"] = [CX.charge_roll_modifier(x, 0), CX.charge_roll_modifier(x, 1), CX.charge_roll_modifier(x, -1)]
		var g: Array = []
		for w in GRANTS:
			g.append(CX.grants(x, w))
		row["grants"] = g
		rows.append(row)
	out["pairs"] = rows
	var units := {}
	for gid in group:
		var id := str(gid)
		units[id] = {"pile_in": CX.pile_in_inches(id), "consolidation": CX.consolidation_objective_override(id),
			"fod": CX.fod_roll(id, 0), "advanced_shoot": CX.may_select_advanced_unit_to_shoot(_gs.state.units[id])}
	out["units"] = units
	var cands: Array = CX.Common.friendly_heads(p)
	out["restrict"] = CX.restrict_fight_candidates(p, cands.duplicate())
	out["restrict_in"] = cands
	out["has_window"] = {}
	for w in SELF_WINDOWS + PLAIN_WINDOWS + ["unit_selected_to_move", "unit_has_shot", "enemy_targets_unit_shooting", "enemy_targets_unit_fight", "enemy_ended_move"]:
		out.has_window[w] = CX.player_has_window_stratagem(p, w)
	# Dice hooks (RNG counter recorded).
	var c0 := _counter()
	out["charge_dice"] = {"counter_before": c0, "rolls": CX.roll_charge_dice(), "counter_after": _counter()}
	# PRIME TARGET automatic re-rolls on the live head unit (Godot spends in place).
	var live: Dictionary = _gs.state.units[head]
	var rr := {"counter_before": _counter()}
	var rng = _re.make_rng()
	rr["hit"] = CX.auto_single_reroll_hit({"is_hit": false, "final_roll": 1}, 1, live, 3, 0, 6, rng, 1, false)
	rr["wound"] = CX.auto_single_reroll_wound({"is_wound": false}, 1, live, 0, 4, 6, rng)
	rr["damage"] = CX.auto_single_reroll_damage({"value": 1, "rolled": true}, "D6", live, rng)
	rr["counter_after"] = _counter()
	rr["flags_after"] = live.get("flags", {}).duplicate(true)
	out["auto_reroll"] = rr
	# An enemy attacked: VIGIL UNENDING / IN AURAMITE CLAD waiting for it end (in place).
	var oh: Array = []
	for e in enemies:
		var before := _flags_map()
		CX.on_unit_has_attacked(str(e))
		oh.append({"attacker": str(e), "flags": _flag_changes(before)})
	out["has_attacked"] = oh
	return out

func _reason(r: String) -> int:
	if not _reason_ix.has(r):
		_reason_ix[r] = _reasons.size()
		_reasons.append(r)
	return int(_reason_ix[r])

func _read_gz_json(path: String):
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.is_empty():
		return null
	var raw := bytes.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP)
	return JSON.parse_string(raw.get_string_from_utf8())
