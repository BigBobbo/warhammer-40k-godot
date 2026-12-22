extends SceneTree

# Parity oracle for checklist item 2.8 (stratagem framework + window offers):
# StratagemManager validation / offers / use / expiry over real game states.
#
# Sources (all read-only):
#   --bundles=a.json.gz,b.json.gz,...   replay bundles (v2). Every state is
#       rebuilt by the bundle's own diff replay (initial_snapshot, then per
#       action `_replay_diffs` + `unrecorded_diffs`, per phase event
#       `state_diffs`, applied with GameState.apply_state_changes), so the TS
#       test rebuilds the SAME state with src/state/diffs.ts. Samples:
#         * every phase event (state right after the transition);
#         * every ai_window_decision (state at the decision's position:
#           next_action_index actions + phase_events_before phase events).
#   generated cases: a codex-free bundle state with pokes (CP, usage records,
#       battle-shock, phases, attached units) and op scripts (use, phase end,
#       turn start, battle round start).
#
# Per sample, with the state loaded through GameState.load_from_snapshot
# (managers restored as on a save load):
#   validate  can_use_stratagem(p, id, target, {}) for every core id (10e
#             aliases included) and every faction stratagem of the player,
#             targets "" + every unit the player owns (sorted ids); reasons are
#             interned in `reasons` (index 0 = "" = usable). Plus
#             fire_overwatch_11e in its window ({window_id: movement_phase_end}).
#   offers    StratagemManager.get_all_window_offers(p, window, {phase}) for
#             every known window id and both players (phase samples), or the
#             recorded window + ctx (decision samples); each offer tagged
#             `src`: "core" (a core or non-codex faction stratagem) or "codex".
#   eligible  the core helpers' lists: HI 11e rows, counter-offensive rows,
#             grenade units, FO 11e offer rows, availability of command
#             re-roll / epic challenge / tank shock / HI / counter-offensive.
#   facts     the not-yet-ported rules queries these call (TS injects them):
#             _re.is_unit_engaged, snap_shooting_targets_11e, the
#             ranged-weapon check, and the codex hooks that change core FO
#             eligibility (OrkAbilities.blocks_fire_overwatch,
#             SWAbilities.snap_shooting_block_reason).
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"
#   godot --headless --path 40k -s tools/parity/export_stratagem_offer_goldens.gd -- \
#       --bundles=$PWD/web/packages/engine/test/fixtures/replay/g02_....json.gz,... \
#       --cases --out=$PWD/web/packages/engine/test/fixtures/godot-stratagem-offer-goldens.json
#   (--cases: also write the generated cases, over the FIRST bundle; run several
#   exports in parallel over bundle subsets and merge them with
#   merge_stratagem_offer_goldens.py)
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-stratagem-offer-goldens.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-stratagem-offer-goldens"
const FORMAT_VERSION := 1

const CORE_IDS := ["command_re_roll", "epic_challenge", "insane_bravery", "grenade", "tank_shock",
	"rapid_ingress", "fire_overwatch", "smokescreen", "heroic_intervention", "counter_offensive",
	"go_to_ground", "new_orders", "explosives", "crushing_impact", "fire_overwatch_11e"]

var _out_path := ""
var _bundles: PackedStringArray = []
var _allow_dirty := false
var _with_cases := false
var _frames := 0
var _done := false

var _gs
var _sm
var _tm
var _re
var _reasons: Array = [""]
var _reason_ix: Dictionary = {"": 0}
var _windows: Array = []

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--bundles="):
			_bundles = s.split("=", true, 1)[1].split(",", false)
		elif s == "--allow-dirty":
			_allow_dirty = true
		elif s == "--cases":
			_with_cases = true
	if _out_path == "":
		_out_path = "user://parity/godot-stratagem-offer-goldens.json"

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
		push_error("[OfferGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_sm = root.get_node("StratagemManager")
	_tm = root.get_node("TerrainManager")
	_re = root.get_node("RulesEngine")
	GameConstants.edition = 11
	_windows = _sm.WINDOW_WHEN_TEXT.keys()
	var out := {
		"header": Lib.header("stratagem_offers", {"format": FORMAT, "format_version": FORMAT_VERSION}),
		"core_ids": CORE_IDS,
		"windows": _windows,
		"bundles": [],
		"cases": [],
	}
	var t0 := Time.get_ticks_msec()
	for path in _bundles:
		var b = _read_gz_json(path)
		if not b is Dictionary:
			push_error("[OfferGoldens] cannot read %s" % path)
			return 2
		var rec := _bundle(b)
		rec["file"] = path.get_file()
		out.bundles.append(rec)
		print("[OfferGoldens] %s: %d samples (%d ms)" % [path.get_file(), rec.samples.size(), Time.get_ticks_msec() - t0])
	out["cases"] = _generated_cases() if _with_cases else []
	out["reasons"] = _reasons
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[OfferGoldens] wrote %s (%d reasons)" % [_out_path, _reasons.size()])
	return 0

# ───────────────────────────────────────────────────── bundle replay ──

func _bundle(b: Dictionary) -> Dictionary:
	var st: Dictionary = b.get("initial_snapshot", {}).duplicate(true)
	_gs.state = st
	var actions: Array = b.get("actions", [])
	var events: Array = b.get("phase_events", [])
	var decisions: Array = b.get("ai_window_decisions", [])
	var samples: Array = []
	var ai := 0   # actions applied
	var ei := 0   # phase events applied
	# phase events with after_action_index == -1 come before action 0
	var di := 0
	var total_steps := actions.size()
	while true:
		# decisions positioned here (ai actions and ei events applied)
		while di < decisions.size() and int(decisions[di].get("next_action_index", -1)) == ai and int(decisions[di].get("phase_events_before", -1)) == ei:
			samples.append(_sample({"kind": "decision", "actions": ai, "events": ei, "seq": int(decisions[di].get("seq", di))}, decisions[di]))
			di += 1
		if ei < events.size() and int(events[ei].get("after_action_index", -2)) == ai - 1:
			_gs.state = _apply(_gs.state, events[ei].get("state_diffs", []))
			ei += 1
			samples.append(_sample({"kind": "phase", "actions": ai, "events": ei, "phase": int(_gs.state.meta.phase)}, {}))
			continue
		if ai >= total_steps:
			break
		var a: Dictionary = actions[ai]
		_gs.state = _apply(_gs.state, a.get("action", {}).get("_replay_diffs", []))
		_gs.state = _apply(_gs.state, a.get("unrecorded_diffs", []))
		ai += 1
	return {"samples": samples, "decisions_seen": di, "decisions": decisions.size()}

## Apply diffs to a copy of `st` exactly as GameState.apply_state_changes does.
func _apply(st: Dictionary, diffs) -> Dictionary:
	if not diffs is Array or diffs.is_empty():
		return st
	_gs.state = st
	_gs.apply_state_changes(diffs)
	return _gs.state

# ─────────────────────────────────────────────────────────── sample ──

func _load(st: Dictionary) -> void:
	var copy: Dictionary = st.duplicate(true)
	_gs.load_from_snapshot(copy)
	# load_from_snapshot restores terrain into TerrainManager (LoS reads it).

func _sample(at: Dictionary, decision: Dictionary) -> Dictionary:
	var saved: Dictionary = _gs.state.duplicate(true)
	_load(saved)
	var s := {"at": at}
	# Decision samples (many, mid-action) record the offers of their window
	# only; the snap-target facts are only needed where FIRE OVERWATCH is offered.
	s["facts"] = _facts(decision.is_empty() or str(decision.get("window_id", "")) == "movement_phase_end")
	if decision.is_empty():
		s["validate"] = _validate_matrix()
		var offers := []
		for p in [1, 2]:
			for w in _windows:
				var ctx := {"phase": _sm._phase_to_string(int(_gs.state.meta.phase))}
				var o: Array = _sm.get_all_window_offers(p, str(w), ctx)
				if not o.is_empty():
					offers.append({"player": p, "window_id": str(w), "ctx": ctx, "offers": _tag(o)})
		s["offers"] = offers
		s["eligible"] = _eligible()
	else:
		var ctx: Dictionary = decision.get("ctx", {}).duplicate(true)
		var o2: Array = _sm.get_all_window_offers(int(decision.player), str(decision.window_id), ctx)
		s["offers"] = [{"player": int(decision.player), "window_id": str(decision.window_id), "ctx": ctx, "offers": _tag(o2)}]
	_gs.state = saved
	return s

func _tag(offers: Array) -> Array:
	var out := []
	for o in offers:
		var c: Dictionary = o.duplicate(true)
		var sid := str(o.get("stratagem_id", ""))
		var strat: Dictionary = _sm.stratagems.get(sid, {})
		c["src"] = "core" if (not strat.is_empty() and _sm.codex_for(strat) == null) else "codex"
		out.append(c)
	return out

func _reason(r: String) -> int:
	if not _reason_ix.has(r):
		_reason_ix[r] = _reasons.size()
		_reasons.append(r)
	return int(_reason_ix[r])

func _player_units(p: int) -> Array:
	var ids: Array = []
	for uid in _gs.state.get("units", {}):
		if int(_gs.state.units[uid].get("owner", 0)) == p:
			ids.append(str(uid))
	ids.sort()
	return ids

func _validate_matrix() -> Dictionary:
	var out := {}
	for p in [1, 2]:
		var targets: Array = [""]
		targets.append_array(_player_units(p))
		var ids: Array = CORE_IDS.duplicate()
		for fid in _sm._player_faction_stratagems.get(str(p), []):
			ids.append(str(fid))
		var rows := {}
		for sid in ids:
			var row: Array = []
			for t in targets:
				row.append(_reason(str(_sm.can_use_stratagem(p, sid, t, {}).reason)))
			rows[sid] = row
		var fo: Array = []
		for t in targets:
			fo.append(_reason(str(_sm.can_use_stratagem(p, "fire_overwatch_11e", t, {"window_id": "movement_phase_end"}).reason)))
		rows["fire_overwatch_11e@movement_phase_end"] = fo
		out[str(p)] = {"targets": targets, "rows": rows}
	return out

func _eligible() -> Dictionary:
	var out := {}
	var board: Dictionary = _gs.create_snapshot()
	for p in [1, 2]:
		var e := {}
		e["hi_11e"] = _sm.get_heroic_intervention_eligible_units_11e(p)
		e["counter_offensive"] = _sm.get_counter_offensive_eligible_units(p, [], board, null)
		e["grenade"] = _sm.get_grenade_eligible_units(p)
		e["fo_11e_rows"] = _sm.get_fire_overwatch_offer_targets_11e(p)
		e["available"] = {
			"command_reroll": _sm.is_command_reroll_available(p, ""),
			"tank_shock": _sm.is_tank_shock_available(p),
			"heroic_intervention": _sm.is_heroic_intervention_available(p, ""),
			"counter_offensive": _sm.is_counter_offensive_available(p),
			"fire_overwatch": _sm.is_fire_overwatch_available(p),
		}
		var ec := {}
		for uid in _player_units(p):
			ec[uid] = _sm.is_epic_challenge_available(p, uid)
		e["epic_challenge"] = ec
		out[str(p)] = e
	return out

func _facts(with_snap: bool = true) -> Dictionary:
	var board: Dictionary = _gs.create_snapshot()
	var engaged := {}
	var snap := {}
	var ranged := {}
	var blocks_fo: Array = []
	var sw_snap := {}
	var ork = load("res://scripts/codex/orks/OrkAbilities11e.gd")
	var sw = load("res://scripts/codex/space_wolves/SWAbilities11e.gd")
	for uid in board.get("units", {}):
		var id := str(uid)
		engaged[id] = _re.is_unit_engaged(id, board)
		if not with_snap:
			continue
		var rows: Array = []
		for t in _re.snap_shooting_targets_11e(id, board):
			rows.append({"unit_id": str(t.unit_id), "label": str(t.label), "distance_inches": float(t.distance_inches)})
		if not rows.is_empty():
			snap[id] = rows
		var has_ranged := false
		var wb: Dictionary = _re.get_unit_weapons(id, board)
		for bearer in wb:
			for wid in wb[bearer]:
				if str(_re.get_weapon_profile(wid, board).get("type", "")).to_lower() != "melee":
					has_ranged = true
					break
			if has_ranged:
				break
		ranged[id] = has_ranged
		if ork.blocks_fire_overwatch(id):
			blocks_fo.append(id)
		var r: String = sw.snap_shooting_block_reason(id)
		if r != "":
			sw_snap[id] = r
	var f := {"engaged": engaged, "blocks_fire_overwatch": blocks_fo, "snap_shooting_block_reason": sw_snap}
	if with_snap:
		f["snap"] = snap
		f["ranged"] = ranged
	return f

# ──────────────────────────────────────────────────── generated cases ──

## Cases over the FIRST bundle's state at its first Movement-phase event of
## battle round 2 (codex-free bundle expected first): pokes then ops.
func _generated_cases() -> Array:
	if _bundles.is_empty():
		return []
	var b = _read_gz_json(_bundles[0])
	var base := _state_at_phase(b, 7, 2)
	if base.is_empty():
		push_error("[OfferGoldens] no movement phase in round 2 of %s" % _bundles[0])
		return []
	var p1_units := []
	var p2_units := []
	for uid in base.get("units", {}):
		if int(base.units[uid].get("owner", 0)) == 1:
			p1_units.append(str(uid))
		else:
			p2_units.append(str(uid))
	p1_units.sort()
	p2_units.sort()
	var u1: String = p1_units[0]
	var u1b: String = p1_units[1]
	var u2: String = p2_units[0]
	var turn := int(base.meta.get("battle_round", 1))
	var cases: Array = []
	var phases := [6, 7, 8, 9, 10, 11]
	# 1. phase x active player sweep, CP 0/1/2/10
	for ph in phases:
		for ap in [1, 2]:
			for cp in [0, 1, 2, 10]:
				cases.append(_case("phase%d_ap%d_cp%d" % [ph, ap, cp], base, [
					["meta.phase", ph], ["meta.active_player", ap], ["players.1.cp", cp], ["players.2.cp", cp]], []))
	# 2. usage-history limits: once per battle / turn / phase, 15.01 per unit, attached units, legacy records
	var hist := [
		["battle_insane", {"stratagem_id": "insane_bravery_11e", "player": 1, "target_unit_id": u1, "turn": 1, "phase": 6, "active_player": 1}, 6, 1],
		["phase_reroll_same", {"stratagem_id": "command_re_roll_11e", "player": 1, "target_unit_id": u1, "turn": turn, "phase": 8, "active_player": 1}, 8, 1],
		["phase_reroll_other_active", {"stratagem_id": "command_re_roll_11e", "player": 1, "target_unit_id": u1, "turn": turn, "phase": 8, "active_player": 2}, 8, 1],
		["phase_reroll_legacy", {"stratagem_id": "command_re_roll_11e", "player": 1, "target_unit_id": u1, "turn": turn, "phase": 8}, 8, 1],
		["phase_reroll_prev_round", {"stratagem_id": "command_re_roll_11e", "player": 1, "target_unit_id": u1, "turn": turn - 1, "phase": 8, "active_player": 1}, 8, 1],
		["unit_15_01", {"stratagem_id": "epic_challenge_11e", "player": 1, "target_unit_id": u1b, "turn": turn, "phase": 10, "active_player": 2}, 10, 2],
		["smoke_used", {"stratagem_id": "smokescreen_11e", "player": 1, "target_unit_id": u1, "turn": turn, "phase": 8, "active_player": 2}, 8, 2],
		["fo_used", {"stratagem_id": "fire_overwatch_11e", "player": 1, "target_unit_id": u1, "turn": turn, "phase": 7, "active_player": 2}, 7, 2],
		["swift_ruin_free", {"stratagem_id": "rapid_ingress_11e", "player": 1, "target_unit_id": u1, "turn": turn, "phase": 7, "active_player": 2, "cus11e_swift_ruin": true}, 7, 2],
		["co_used", {"stratagem_id": "counteroffensive_11e", "player": 1, "target_unit_id": u1, "turn": turn, "phase": 10, "active_player": 2}, 10, 2],
	]
	for h in hist:
		cases.append(_case("hist_" + str(h[0]), base, [["meta.phase", h[2]], ["meta.active_player", h[3]], ["players.1.cp", 10],
			["stratagem_manager.usage_history.1", [h[1]]]], []))
	# 3. battle-shock / round 1 rapid ingress / out-of-phase / embarked
	cases.append(_case("shocked_target", base, [["meta.phase", 10], ["meta.active_player", 2], ["players.1.cp", 10],
		["units.%s.flags.battle_shocked" % u1, true]], []))
	cases.append(_case("round1_ingress", base, [["meta.phase", 7], ["meta.active_player", 2], ["meta.battle_round", 1], ["players.1.cp", 10]], []))
	# 4. op scripts: use -> expire
	cases.append(_case("ops_smoke_counter_epic", base, [["meta.phase", 8], ["meta.active_player", 2], ["players.1.cp", 10],
		["units.%s.meta.keywords" % u1, ["INFANTRY", "SMOKE"]]], [
		["use", 1, "smokescreen", u1, {}],
		["use", 1, "smokescreen", u1b, {}],
		["phase_end", 8],
		["poke", "meta.phase", 10],
		["use", 1, "counter_offensive", u1, {}],
		["use", 1, "epic_challenge", u1b, {}],
		["use", 1, "epic_challenge", u1b, {}],
		["phase_end", 10],
		["poke", "meta.active_player", 1],
		["poke", "meta.phase", 6],
		["use", 1, "insane_bravery", u1, {}],
		["use", 1, "insane_bravery", u1b, {}],
		["poke", "meta.phase", 7],
		["use", 1, "command_re_roll", u1, {}],
		["use", 1, "command_re_roll", u1b, {}],
		["use", 1, "fire_overwatch", u1, {}],
		["turn_start", 1],
		["round_start", turn + 1],
	]))
	cases.append(_case("ops_fire_overwatch_window", base, [["meta.phase", 7], ["meta.active_player", 2], ["players.1.cp", 3]], [
		["offers", 1, "movement_phase_end", {"phase": "movement"}],
		["use_first_offer", 1, "movement_phase_end"],
		["use_first_offer", 1, "movement_phase_end"],
		["offers", 1, "movement_phase_end", {"phase": "movement"}],
	]))
	cases.append(_case("ops_cp_short", base, [["meta.phase", 9], ["meta.active_player", 2], ["players.1.cp", 1]], [
		["use", 1, "heroic_intervention", u1, {}],
		["use", 1, "heroic_intervention", u1b, {}],
		["poke", "players.1.cp", 1],
		["poke", "meta.phase", 10],
		["use", 1, "counter_offensive", u1, {}],
	]))
	return cases

func _state_at_phase(b: Dictionary, phase: int, round_n: int) -> Dictionary:
	var st: Dictionary = b.get("initial_snapshot", {}).duplicate(true)
	var actions: Array = b.get("actions", [])
	var events: Array = b.get("phase_events", [])
	var ai := 0
	var ei := 0
	while true:
		if ei < events.size() and int(events[ei].get("after_action_index", -2)) == ai - 1:
			st = _apply(st, events[ei].get("state_diffs", []))
			ei += 1
			if int(st.meta.phase) == phase and int(st.meta.get("battle_round", 1)) == round_n:
				return st.duplicate(true)
			continue
		if ai >= actions.size():
			break
		st = _apply(st, actions[ai].get("action", {}).get("_replay_diffs", []))
		st = _apply(st, actions[ai].get("unrecorded_diffs", []))
		ai += 1
	return {}

func _case(id: String, base: Dictionary, pokes: Array, ops: Array) -> Dictionary:
	var st: Dictionary = base.duplicate(true)
	_gs.state = st
	var diffs: Array = []
	for p in pokes:
		diffs.append({"op": "set", "path": str(p[0]), "value": p[1]})
	_gs.apply_state_changes(diffs.duplicate(true))
	var start: Dictionary = _gs.state.duplicate(true)
	_load(start)
	var c := {"id": id, "pokes": diffs, "facts": _facts(), "validate": _validate_matrix(), "eligible": _eligible()}
	var steps: Array = []
	var last_offers: Array = []
	for op in ops:
		var step := {"op": op}
		match str(op[0]):
			"use":
				var r: Dictionary = _sm.use_stratagem(int(op[1]), str(op[2]), str(op[3]), op[4])
				step["result"] = _use_view(r)
			"offers":
				last_offers = _sm.get_all_window_offers(int(op[1]), str(op[2]), op[3])
				step["result"] = _tag(last_offers)
			"use_first_offer":
				var o: Array = _sm.get_all_window_offers(int(op[1]), str(op[2]), {"phase": "movement"})
				if o.is_empty():
					step["result"] = {"none": true}
				else:
					var t: Dictionary = o[0].targets[0]
					var ctx := {"window_id": str(op[2]), "phase": "movement"}
					if t.has("secondary"):
						ctx["secondary_id"] = str(t.secondary.options[0].id)
					var r2: Dictionary = _sm.use_stratagem(int(op[1]), str(o[0].stratagem_id), str(t.unit_id), ctx)
					step["used"] = [str(o[0].stratagem_id), str(t.unit_id), ctx]
					step["result"] = _use_view(r2)
			"phase_end":
				_sm.on_phase_end(int(op[1]))
			"turn_start":
				_sm.on_turn_start(int(op[1]))
			"round_start":
				_sm.on_battle_round_start(int(op[1]))
			"poke":
				_gs.apply_state_changes([{"op": "set", "path": str(op[1]), "value": op[2]}])
		step["after"] = _after()
		steps.append(step)
	c["steps"] = steps
	return c

func _use_view(r: Dictionary) -> Dictionary:
	var v := {"success": bool(r.get("success", false)), "error": str(r.get("error", "")), "cp_cost": int(r.get("cp_cost", -1)),
		"diffs": r.get("diffs", []), "followup": r.get("followup", {})}
	return v

func _after() -> Dictionary:
	var flags := {}
	for uid in _gs.state.get("units", {}):
		flags[str(uid)] = _gs.state.units[uid].get("flags", {}).duplicate(true)
	var dump: Dictionary = _sm.get_state_for_save()
	var hist := {}
	for k in dump.usage_history:
		var rows: Array = []
		for r in dump.usage_history[k]:
			var c: Dictionary = r.duplicate(true)
			c.erase("timestamp")
			rows.append(c)
		hist[str(k)] = rows
	return {"cp": [int(_gs.state.players["1"].get("cp", 0)), int(_gs.state.players["2"].get("cp", 0))],
		"usage_history": hist, "active_effects": dump.active_effects, "flags": flags}

func _read_gz_json(path: String):
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.is_empty():
		return null
	var raw := bytes.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP)
	return JSON.parse_string(raw.get_string_from_utf8())
