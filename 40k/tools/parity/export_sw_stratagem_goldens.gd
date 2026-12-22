extends SceneTree

# Parity oracle for checklist item 3.8 (Space Wolves codex stratagems, session
# Y5b): SWCodex11e.gd + its three group scripts (SWCodexCombat /
# SWCodexMovement / SWCodexCommand) called DIRECTLY (no StratagemManager in
# between) over real game states, recording what the TS port
# (web/packages/engine/src/codex/space_wolves/codex*.ts) must reproduce:
#
#   eligible   SWCodex11e.eligible_targets(strat, p, window, ctx) for every
#              Space Wolves codex row x every generated window ctx (non-empty
#              only; the TS test checks the rest are empty)
#   validate   validate(strat, p, target, ctx): every own unit + "" with {}
#              (the S panel probe), and the windowed checks (self windows: the
#              ctx unit; other windows: every own unit) -> interned reasons
#   ai         ai_kind + ai_score of every eligible target
#   apply      apply(strat, target, ctx + window_id [+ variant]) for every
#              eligible target (capped per stratagem): diffs, follow-up, the
#              RNG counter before / after (RNGService.test_mode_seed, the shared
#              counter: BATTLE INSTINCTS rolls its D3 here)
#   clear      after the apply diffs: clear(strat, target), the units whose
#              flags / keywords changed and their flags + keywords after
#              (Godot erases in place)
#   hooks      (first apply of each stratagem per sample) the engine hooks over
#              the target's Attached unit x the 3 nearest enemy units, both
#              directions: apply_hit_bits / apply_wound_bits (+ ledgers),
#              damage_minus, fnp_vs_mortal, on_unit_has_attacked (flags after)
#
# Samples: the given .w40ksave fixtures (--saves=, tests/saves/sw11e_*: the
# Godot Space Wolves tests' own boards, the Space Wolves player given all three
# detachments as test_sw11e_stratagems.gd does) and phase events of the given
# replay bundles (every --stride-th event in the Command..Fight phases), each
# in two variants: "base" (the state as recorded) and "kw" (pokes: every unit
# gets the keywords the Space Wolves stratagems test, CHARACTER on every third,
# charged_this_turn on every other), so every stratagem is reached. The TS test
# rebuilds each state with the bundle's diff replay
# (test/support/stratagem-goldens.ts walkBundle) and applies the same pokes.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty). The committed
# golden = one run per source (in parallel), merged:
#   export PATH="$HOME/bin:$PATH"; R=$PWD/web/packages/engine/test/fixtures/replay-astartes; S=$PWD/40k/tests/saves
#   godot --headless --path 40k -s tools/parity/export_sw_stratagem_goldens.gd -- \
#       --saves=$S/sw11e_s3_active.w40ksave,$S/sw11e_s3_reactive.w40ksave,...(the sw11e_s4_*) --out=/tmp/w0.json
#   godot ... -- --bundles=$R/g26_wvm_purge_the_foe_vs_reconnaissance_2_4026.json.gz --stride=7 --out=/tmp/w1.json
#   (same for g25 / g28 / g30 -> w2 / w3 / w4)
#   python3 40k/tools/parity/merge_sw_stratagem_goldens.py /tmp/all.json /tmp/w0.json ... /tmp/w4.json
#   gzip -9 -n -c /tmp/all.json > web/packages/engine/test/fixtures/godot-sw-stratagem-goldens.json.gz
# --stride must be coprime with 6 (a battle round is 6 phase events), or every
# sample lands in the same phase.
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-sw-stratagem-goldens"
const FORMAT_VERSION := 1
const TEST_SEED := 4343

const DETS := ["Saga of the Great Wolf", "Champions of Fenris", "Saga of the Beastslayer"]
const SELF_WINDOWS := ["unit_selected_to_fight", "unit_selected_to_shoot"]
const KW_POKE := ["ADEPTUS ASTARTES", "INFANTRY", "MOUNTED", "WALKER", "BLOOD CLAWS", "THUNDERWOLF CAVALRY", "WULFEN"]
const MAX_APPLIES_PER_STRAT := 4
const PANEL := ["wolf-totems-saga-of-the-great-wolf"]

var _out_path := ""
var _bundles: PackedStringArray = []
var _saves: PackedStringArray = []
var _stride := 5
var _allow_dirty := false
var _frames := 0
var _done := false

var CX  # SWCodex11e.gd, loaded at run time (its dependencies name autoloads)
var _gs
var _sm
var _re
var _reasons: Array = [""]
var _reason_ix: Dictionary = {"": 0}
var _strats: Array = []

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
		_out_path = "user://parity/godot-sw-stratagem-goldens.json"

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
		push_error("[SwStratGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_sm = root.get_node("StratagemManager")
	_re = root.get_node("RulesEngine")
	CX = load("res://scripts/codex/space_wolves/SWCodex11e.gd")
	GameConstants.edition = 11
	_re.RNGService.test_mode_seed = TEST_SEED
	_re.RNGService._test_seed_counter = 0
	var out := {
		"header": Lib.header("sw_stratagems", {"format": FORMAT, "format_version": FORMAT_VERSION}),
		"test_seed": TEST_SEED,
		"kw_poke": KW_POKE,
		"pinned": {"HIT_REROLL_ONES": int(_re.HitModifier.REROLL_ONES), "WOUND_REROLL_ONES": int(_re.WoundModifier.REROLL_ONES),
			"WOUND_REROLL_ONES_TWOS": int(_re.WoundModifier.REROLL_ONES_TWOS)},
		"registered": CX.all_registered_ids(),
		"implemented": CX.all_implemented_ids(),
		"strats": [],
		"samples": [],
	}
	var t0 := Time.get_ticks_msec()
	for path in _bundles:
		var b = _read_gz_json(path)
		if not b is Dictionary:
			push_error("[SwStratGoldens] cannot read %s" % path)
			return 2
		var n := _bundle(b, path.get_file(), out.samples)
		print("[SwStratGoldens] %s: %d samples (%d ms)" % [path.get_file(), n, Time.get_ticks_msec() - t0])
	for path in _saves:
		var st: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string(path))
		if st.is_empty():
			push_error("[SwStratGoldens] cannot deserialize %s" % path)
			return 2
		# test_sw11e_stratagems.gd._stage_fixture: the Space Wolves player gets all three detachments.
		var dets: Array = []
		for p in [1, 2]:
			var f: Dictionary = st.get("factions", {}).get(str(p), {})
			if "wolves" in str(f.get("name", "")).to_lower():
				dets.append({"op": "set", "path": "factions.%d.detachment" % p, "value": DETS[0]})
				dets.append({"op": "set", "path": "factions.%d.detachments" % p, "value": DETS.duplicate()})
		_gs.state = st
		if not dets.is_empty():
			_gs.apply_state_changes(dets.duplicate(true))
		var at := {"file": "save:" + path.get_file(), "actions": -1, "events": -1, "phase": int(_gs.state.meta.phase), "detachment_pokes": dets}
		for variant in ["base", "kw"]:
			out.samples.append(_sample(at, variant))
		print("[SwStratGoldens] %s: 2 samples (%d ms)" % [path.get_file(), Time.get_ticks_msec() - t0])
	out["strats"] = _strats
	out["reasons"] = _reasons
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[SwStratGoldens] wrote %s (%d samples, %d reasons)" % [_out_path, out.samples.size(), _reasons.size()])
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
				var at := {"file": file, "actions": ai, "events": ei, "phase": ph, "detachment_pokes": []}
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

## Load `st` + pokes as a save load does (StratagemManager reloads the players' faction rows).
func _load(st: Dictionary, pokes: Array) -> void:
	_gs.state = st.duplicate(true)
	if not pokes.is_empty():
		_gs.apply_state_changes(pokes.duplicate(true))
	_gs.load_from_snapshot(_gs.state.duplicate(true))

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
		if k % 3 == 0 and not "CHARACTER" in kws:
			kws.append("CHARACTER")
		out.append({"op": "set", "path": "units.%s.meta.keywords" % uid, "value": kws})
		if k % 2 == 0:
			out.append({"op": "set", "path": "units.%s.flags.charged_this_turn" % uid, "value": true})
		k += 1
	return out

func _sample(at: Dictionary, variant: String) -> Dictionary:
	var saved: Dictionary = _gs.state.duplicate(true)
	var pokes := _pokes(variant, saved)
	_load(saved, pokes)
	var loaded: Dictionary = _gs.state.duplicate(true)
	var s := {"at": at, "variant": variant, "pokes": pokes, "players": {}}
	for p in [1, 2]:
		s.players[str(p)] = _player(p, loaded)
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

func _nearest_enemy(uid: String) -> String:
	var near := _heads_near(uid, 1)
	return str(near[0]) if not near.is_empty() else ""

func _ctxs(p: int) -> Array:
	var own := _own_units(p)
	var out: Array = []
	for w in SELF_WINDOWS:
		for u in own:
			var c := {"unit_id": u}
			if w == "unit_selected_to_shoot" and int(own.find(u)) % 2 == 0:
				var ne := _nearest_enemy(u)
				c["planned_target_unit_ids"] = [ne] if ne != "" else []
			out.append({"w": w, "ctx": c})
	for mt in ["normal", "advance", "fall_back", "remain_stationary"]:
		for u in own:
			out.append({"w": "unit_selected_to_move", "ctx": {"unit_id": u, "move_type": mt}})
	for u in own:
		var ne := _nearest_enemy(u)
		out.append({"w": "unit_declares_charge", "ctx": {"unit_id": u, "target_unit_ids": [ne] if ne != "" else []}})
	for w in ["enemy_targets_unit_shooting", "enemy_targets_unit_fight"]:
		for u in own:
			out.append({"w": w, "ctx": {"target_unit_ids": [u], "attacker_unit_id": _nearest_enemy(u)}})
	for u in own:
		var ne := _nearest_enemy(u)
		out.append({"w": "enemy_has_shot", "ctx": {"attacker_unit_id": ne, "targeted_unit_ids": [u], "hit_unit_ids": []}})
		out.append({"w": "enemy_has_shot", "ctx": {"attacker_unit_id": ne, "hit_unit_ids": [u]}})
	out.append({"w": "fight_phase_end", "ctx": {"phase": "fight"}})
	out.append({"w": "command_phase_main", "ctx": {"phase": "command"}})
	return out

func _strat_rows() -> Array:
	if not _strats.is_empty():
		return _strats
	# Every Space Wolves row of Stratagems.csv (all detachments), as the loader parses it.
	var by_csv := {}
	var loader = _sm._faction_loader
	var all: Dictionary = loader.load_all_faction_stratagems("Space Wolves")
	for det in all:
		for st in all[det]:
			if CX.handles(st):
				by_csv[str(st.get("csv_id", ""))] = st
	for csv in CX.all_registered_ids():
		var st: Dictionary = by_csv.get(csv, {"csv_id": csv, "name": csv.to_upper(), "cp_cost": 1,
			"effects": [{"type": "custom:sw11e"}], "timing": {"windows": []}})
		_strats.append({"id": str(st.get("id", csv)), "csv_id": csv, "name": str(st.get("name", "")), "cp_cost": st.get("cp_cost", 1),
			"effects": [{"type": "custom:sw11e"}], "timing": {"windows": st.get("timing", {}).get("windows", [])},
			"synthesized": not by_csv.has(csv)})
	return _strats

func _player(p: int, loaded: Dictionary) -> Dictionary:
	var strats := _strat_rows()
	var ctxs := _ctxs(p)
	var own := _own_units(p)
	var eligible: Array = []
	var validate: Array = []
	var ai: Array = []
	var applies: Array = []
	var hooked := {}
	var napplied := {}
	var faction_ids: Array = []
	for s in _sm.get_faction_stratagems_for_player(p):
		faction_ids.append(str(s.get("csv_id", "")))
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
				var targets: Array = [str(c.ctx.get("unit_id", ""))] if c.ctx.has("unit_id") else own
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
					applies.append(_apply_one(si, st, ci, tid, actx, loaded, not hooked.has(si)))
					hooked[si] = true
	# Panel stratagems (no window): the probe, and every own unit it accepts (+ its AI score).
	for si in strats.size():
		var stp: Dictionary = strats[si]
		if not str(stp.csv_id) in PANEL:
			continue
		for t in own:
			if not bool(CX.validate(stp, p, t, {}).get("ok", false)):
				continue
			ai.append({"s": si, "ctx": -1, "t": t, "kind": CX.ai_kind(stp), "score": CX.ai_score(stp, p, t, "", {})})
			if int(napplied.get(si, 0)) >= MAX_APPLIES_PER_STRAT:
				continue
			napplied[si] = int(napplied.get(si, 0)) + 1
			applies.append(_apply_one(si, stp, -1, t, {}, loaded, not hooked.has(si)))
			hooked[si] = true
	_gs.state = loaded.duplicate(true)
	return {"faction_csv_ids": faction_ids, "is_sw_army": CX.Common.is_sw_army(p), "ctxs": ctxs, "eligible": eligible,
		"validate": validate, "ai": ai, "applies": applies}

func _apply_ctxs(wctx: Dictionary, entry: Dictionary) -> Array:
	var out: Array = []
	if entry.has("variants"):
		for v in entry.variants:
			var c: Dictionary = wctx.duplicate(true)
			c["variant_id"] = str(v.id)
			out.append(c)
		# a use without a doctrine choice (the AI pick)
		out.append(wctx.duplicate(true))
	else:
		out.append(wctx.duplicate(true))
	return out

func _unit_state_map() -> Dictionary:
	var out := {}
	for uid in _gs.state.get("units", {}):
		var u: Dictionary = _gs.state.units[uid]
		out[str(uid)] = {"flags": u.get("flags", {}).duplicate(true), "keywords": u.get("meta", {}).get("keywords", []).duplicate(true)}
	return out

func _unit_state_changes(before: Dictionary) -> Dictionary:
	var out := {}
	var now := _unit_state_map()
	for uid in now:
		if not before.has(uid) or JSON.stringify(before[uid]) != JSON.stringify(now[uid]):
			out[uid] = now[uid]
	return out

func _counter() -> int:
	return int(_re.RNGService._test_seed_counter)

func _apply_one(si: int, st: Dictionary, ci: int, tid: String, actx: Dictionary, loaded: Dictionary, with_hooks: bool) -> Dictionary:
	_gs.state = loaded.duplicate(true)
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
	# The effect in place, then its expiry.
	_gs.apply_state_changes(diffs.duplicate(true))
	if with_hooks:
		rec["hooks"] = _hooks(tid)
	var before := _unit_state_map()
	CX.clear(st, tid)
	rec["clear_units"] = _unit_state_changes(before)
	_gs.state = loaded.duplicate(true)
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
		var hl: Array = []
		var hr: Array = []
		row["hit"] = [CX.apply_hit_bits(0, x, y, true, hl), CX.apply_hit_bits(0, x, y, false, hr), CX.apply_hit_bits(4, x, y, true, [])]
		row["hit_ledgers"] = [hl, hr]
		var wl: Array = []
		var wr: Array = []
		row["wound"] = [CX.apply_wound_bits(0, x, y, true, wl), CX.apply_wound_bits(0, x, y, false, wr), CX.apply_wound_bits(8, x, y, true, [])]
		row["wound_ledgers"] = [wl, wr]
		rows.append(row)
	out["pairs"] = rows
	var units := {}
	for gid in group + enemies:
		var id := str(gid)
		units[id] = {"damage_minus": CX.damage_minus(_gs.state.units[id]), "fnp_vs_mortal": CX.fnp_vs_mortal(_gs.state.units[id])}
	out["units"] = units
	# An enemy attacked: HEROIC RESOLVE waiting for it ends (in place).
	var oh: Array = []
	for e in enemies:
		var before := _unit_state_map()
		CX.on_unit_has_attacked(str(e))
		oh.append({"attacker": str(e), "units": _unit_state_changes(before)})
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
