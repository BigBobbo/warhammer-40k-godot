extends SceneTree

# Parity oracle for the Codex: Space Marines stratagem AI (session Z5): the
# SMCodex11e.ai_kind / ai_score AIDecisionMaker reaches through
# _codex_for_strat (decide_window_stratagem, AIDecisionMaker.gd:27019-27050;
# the shooting reactive dialog, :26852; the S-panel heuristic, :26428), called
# DIRECTLY over real game states. The TS port is the engine's SM_DISPATCHER
# (web/packages/engine/src/codex/space_marines), which the AI package's
# CODEX_STRAT_AI delegates to.
#
#   eligible   SMCodex11e.eligible_targets(strat, p, window, ctx) for every
#              registered Space Marines row x every generated window ctx (the
#              offers' targets; non-empty only, the TS test checks the rest)
#   ai         ai_kind + ai_score(strat, p, target, window, ctx) of every
#              eligible target (the window path), and ai_score(strat, p, unit,
#              "", {"phase": <the state's phase>}) of every row x every own unit
#              (the S-panel path: every registered row, eligible or not)
#   abilities  SMAbilitiesA / B / C.window_offers(p, window, ctx + window_id) for
#              every generated window ctx (+ phase_start per phase) and each
#              offer target's ai_score(p, sid, target, window, ctx) (the
#              datasheet ability cards decide_window_stratagem scores, :27040-27048)
#
# Samples: the SM test fixtures (tests/saves/sm11e_*.w40ksave, every Space
# Marine player given all SMDetachmentsA + B detachments) and phase events of
# the given replay bundles (every --stride-th event in Command..Fight), each in
# two variants: "base" (as recorded) and "kw" (pokes: keyword sets rotated over
# the units so every row's keyword test is reached, charged_this_turn on every
# other unit). The TS test rebuilds the bundle states with the diff replay
# (test/support/stratagem-goldens.ts statesAt) and applies the same pokes.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"; R=$PWD/web/packages/engine/test/fixtures/replay-astartes
#   godot --headless --path 40k -s tools/parity/export_sm11e_ai_score_goldens.gd -- \
#       --saves --bundles=$R/g27_mvo_reconnaissance_vs_reconnaissance_2_4027.json.gz,... --stride=7 \
#       --out=$PWD/web/packages/engine/test/fixtures/godot-sm11e-ai-score-goldens.json
#   gzip -9 -n -f web/packages/engine/test/fixtures/godot-sm11e-ai-score-goldens.json
# --stride must be coprime with 6 (a battle round is 6 phase events).
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-sm11e-ai-score-goldens"
const FORMAT_VERSION := 1
const TEST_SEED := 4343

## Every SMDetachmentsA + B detachment (as export_sm11e_ai_decide_goldens.gd).
const ALL_DETS := ["gladius task force", "ironstorm spearhead", "stormlance task force", "gauntlet task force", "phobos shadow force", "tacticus attack force", "phobos shock force",
	"terminator storm force", "assault brethren", "gravis linebreaker force", "devastator brethren", "gravis siege force", "tactical brethren", "ironclad champions", "tacticus firestorm force"]
## kw variant: unit k gets ADEPTUS ASTARTES + KW_SETS[k % 3].
const KW_SETS := [["INFANTRY", "TACTICUS", "GRAVIS"], ["VEHICLE", "WALKER", "DREADNOUGHT", "TRANSPORT", "SPEEDER"], ["INFANTRY", "PHOBOS", "TERMINATOR", "MOUNTED", "FLY", "SCOUT SQUAD"]]

var _out_path := ""
var _bundles: PackedStringArray = []
var _with_saves := false
var _stride := 7
var _allow_dirty := false
var _frames := 0
var _done := false

var CX  # SMCodex11e.gd, loaded at run time (its dependencies name autoloads)
var AB := {}  # "A" / "B" / "C" -> SMAbilitiesA / B / C.gd (loaded at run time)
var _gs
var _sm
var _re
var _strats: Array = []

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--bundles="):
			_bundles = s.split("=", true, 1)[1].split(",", false)
		elif s == "--saves":
			_with_saves = true
		elif s.begins_with("--stride="):
			_stride = int(s.split("=", true, 1)[1])
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-sm11e-ai-score-goldens.json"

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
		push_error("[SmAiScoreGoldens] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_sm = root.get_node("StratagemManager")
	_re = root.get_node("RulesEngine")
	var ai = root.get_node_or_null("AIPlayer")
	if ai:
		ai.enabled = false
	CX = load("res://scripts/codex/space_marines/SMCodex11e.gd")
	AB = {"A": load("res://scripts/codex/space_marines/SMAbilitiesA.gd"), "B": load("res://scripts/codex/space_marines/SMAbilitiesB.gd"),
		"C": load("res://scripts/codex/space_marines/SMAbilitiesC.gd")}
	GameConstants.edition = 11
	_re.RNGService.test_mode_seed = TEST_SEED
	_re.RNGService._test_seed_counter = 0
	var out := {
		"header": Lib.header("sm11e_ai_score", {"format": FORMAT, "format_version": FORMAT_VERSION}),
		"kw_sets": KW_SETS,
		"registered": CX.all_registered_ids(),
		"implemented": CX.all_implemented_ids(),
		"strats": [],
		"samples": [],
	}
	var t0 := Time.get_ticks_msec()
	if _with_saves:
		for f in _save_files():
			var st: Dictionary = root.get_node("StateSerializer").deserialize_game_state(FileAccess.get_file_as_string("res://tests/saves/" + f))
			if st.is_empty():
				push_error("[SmAiScoreGoldens] cannot deserialize %s" % f)
				return 2
			_gs.state = st
			var at := {"file": "save:" + f, "actions": -1, "events": -1, "phase": int(_gs.state.meta.phase), "detachment_pokes": _det_pokes(st)}
			for variant in ["base", "kw"]:
				out.samples.append(_sample(at, variant))
			print("[SmAiScoreGoldens] %s: 2 samples (%d ms)" % [f, Time.get_ticks_msec() - t0])
	for path in _bundles:
		var b = _read_gz_json(path)
		if not b is Dictionary:
			push_error("[SmAiScoreGoldens] cannot read %s" % path)
			return 2
		var n := _bundle(b, path.get_file(), out.samples)
		print("[SmAiScoreGoldens] %s: %d samples (%d ms)" % [path.get_file(), n, Time.get_ticks_msec() - t0])
	out["strats"] = _strats
	var totals := {"samples": out.samples.size(), "eligible": 0, "window_ai": 0, "panel_ai": 0, "nonzero": 0, "ability_offers": 0, "ability_ai": 0, "ability_nonzero": 0}
	for s in out.samples:
		for pk in s.players:
			var pr: Dictionary = s.players[pk]
			totals.eligible += pr.eligible.size()
			totals.window_ai += pr.ai.size()
			totals.panel_ai += pr.panel.size()
			totals.ability_offers += pr.abilities.size()
			for ab in pr.abilities:
				totals.ability_ai += ab.scores.size()
				for sc in ab.scores:
					if float(sc) != 0.0:
						totals.ability_nonzero += 1
			for a in pr.ai:
				if float(a.score) != 0.0:
					totals.nonzero += 1
			for a in pr.panel:
				totals.panel_ai += a.scores.size() - 1
				for sc in a.scores:
					if float(sc) != 0.0:
						totals.nonzero += 1
	out["totals"] = totals
	print("[SmAiScoreGoldens] totals %s" % JSON.stringify(totals))
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	print("[SmAiScoreGoldens] wrote %s" % _out_path)
	return 0

func _save_files() -> Array:
	var out: Array = []
	var dir := DirAccess.open("res://tests/saves")
	for f in dir.get_files():
		if f.ends_with(".w40ksave") and f.begins_with("sm11e_"):
			out.append(f)
	out.sort()
	return out

## Every Space Marine player's faction takes all SMDetachmentsA + B detachments.
func _det_pokes(st: Dictionary) -> Array:
	var out: Array = []
	var Common = CX.Common
	_gs.state = st
	for p in [1, 2]:
		if Common.is_sm_army(p):
			out.append({"op": "set", "path": "factions.%d.detachment" % p, "value": ALL_DETS[0]})
			out.append({"op": "set", "path": "factions.%d.detachments" % p, "value": ALL_DETS.duplicate()})
	return out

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
		for kw in ["ADEPTUS ASTARTES"] + KW_SETS[k % 3]:
			if not kw in kws:
				kws.append(kw)
		out.append({"op": "set", "path": "units.%s.meta.keywords" % uid, "value": kws})
		if k % 2 == 0:
			out.append({"op": "set", "path": "units.%s.flags.charged_this_turn" % uid, "value": true})
		k += 1
	return out

func _sample(at: Dictionary, variant: String) -> Dictionary:
	var saved: Dictionary = _gs.state.duplicate(true)
	var pokes: Array = at.detachment_pokes.duplicate(true)
	_gs.state = saved.duplicate(true)
	if not pokes.is_empty():
		_gs.apply_state_changes(pokes.duplicate(true))
	var vp := _pokes(variant, _gs.state)
	_load(_gs.state, vp)
	var s := {"at": at, "variant": variant, "pokes": vp, "players": {}}
	for p in [1, 2]:
		s.players[str(p)] = _player(p)
	_gs.state = saved
	return s

func _own_units(p: int) -> Array:
	var ids: Array = []
	for uid in _gs.state.get("units", {}):
		if int(_gs.state.units[uid].get("owner", 0)) == p:
			ids.append(str(uid))
	ids.sort()
	return ids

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

func _nearest_enemy(uid: String) -> String:
	var near := _heads_near(uid, 1)
	return str(near[0]) if not near.is_empty() else ""

## The window ctxs the SM groups read (unit_id / attacker_unit_id / target_unit_ids /
## planned_target_unit_ids / enemy_unit_id / hit_unit_ids / move_type / phase).
func _ctxs(p: int) -> Array:
	var own := _own_units(p)
	var out: Array = []
	for w in ["unit_selected_to_fight", "unit_selected_to_shoot", "unit_has_shot", "unit_ended_charge_move", "unit_selected_to_consolidate"]:
		for u in own:
			var c := {"unit_id": u}
			var ne := _nearest_enemy(u)
			if w == "unit_selected_to_shoot" or w == "unit_has_shot":
				c["planned_target_unit_ids"] = [ne] if ne != "" else []
				c["hit_unit_ids"] = [ne] if ne != "" else []
			if w == "unit_selected_to_fight":
				c["target_unit_ids"] = [ne] if ne != "" else []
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
		out.append({"w": "enemy_has_fought", "ctx": {"attacker_unit_id": ne, "target_unit_ids": [u]}})
		out.append({"w": "enemy_ended_move", "ctx": {"enemy_unit_id": ne, "unit_id": ne}})
	for pw in [["fight_phase_start", "fight"], ["fight_phase_end", "fight"], ["movement_phase_end", "movement"], ["command_phase_main", "command"], ["command_phase_opponent", "command"],
			["phase_start", "command"], ["phase_start", "movement"], ["phase_start", "shooting"], ["phase_start", "charge"], ["phase_start", "fight"]]:
		out.append({"w": pw[0], "ctx": {"phase": pw[1]}})
	return out

func _strat_rows() -> Array:
	if not _strats.is_empty():
		return _strats
	# Every Space Marines codex row of Stratagems.csv (all detachments), as the loader parses it.
	var by_csv := {}
	var loader = _sm._faction_loader
	if loader == null:
		_sm._init_faction_loader()
		loader = _sm._faction_loader
	var all: Dictionary = loader.load_all_faction_stratagems("Space Marines")
	for det in all:
		for st in all[det]:
			if CX.handles(st):
				by_csv[str(st.get("csv_id", ""))] = st
	for csv in CX.all_registered_ids():
		var st: Dictionary = by_csv.get(csv, {"csv_id": csv, "name": csv.to_upper(), "cp_cost": 1,
			"effects": [{"type": "custom:sm11e"}], "timing": {"windows": []}})
		_strats.append({"id": str(st.get("id", csv)), "csv_id": csv, "name": str(st.get("name", "")), "cp_cost": st.get("cp_cost", 1),
			"effects": [{"type": "custom:sm11e"}], "timing": {"windows": st.get("timing", {}).get("windows", [])},
			"synthesized": not by_csv.has(csv)})
	return _strats

func _player(p: int) -> Dictionary:
	var strats := _strat_rows()
	var ctxs := _ctxs(p)
	var own := _own_units(p)
	var eligible: Array = []
	var ai: Array = []
	var panel: Array = []
	var phase := _phase_name()
	for si in strats.size():
		var st: Dictionary = strats[si]
		for ci in ctxs.size():
			var c: Dictionary = ctxs[ci]
			var el: Array = CX.eligible_targets(st, p, str(c.w), c.ctx.duplicate(true))
			if el.is_empty():
				continue
			eligible.append({"s": si, "ctx": ci, "targets": el})
			for e in el:
				var tid := str(e.get("unit_id", ""))
				ai.append({"s": si, "ctx": ci, "t": tid, "kind": CX.ai_kind(st), "score": CX.ai_score(st, p, tid, str(c.w), c.ctx.duplicate(true))})
		var scores: Array = []
		for t in own:
			scores.append(CX.ai_score(st, p, t, "", {"phase": phase}))
		panel.append({"s": si, "kind": CX.ai_kind(st), "scores": scores})
	# Datasheet ability cards: each module's offers in each window ctx, every offer target scored.
	var abilities: Array = []
	for ci in ctxs.size():
		var c: Dictionary = ctxs[ci]
		var wctx: Dictionary = c.ctx.duplicate(true)
		wctx["window_id"] = c.w
		for m in ["A", "B", "C"]:
			for o in AB[m].window_offers(p, str(c.w), wctx.duplicate(true)):
				var sid := str(o.get("stratagem_id", ""))
				var tids: Array = []
				var scores: Array = []
				for t in o.get("targets", []):
					var tid := str(t.get("unit_id", ""))
					tids.append(tid)
					scores.append(AB[m].ai_score(p, sid, tid, str(c.w), wctx.duplicate(true)))
				abilities.append({"m": m, "ctx": ci, "sid": sid, "offer": o, "targets": tids, "scores": scores})
	return {"own": own, "phase": phase, "ctxs": ctxs, "eligible": eligible, "ai": ai, "panel": panel, "abilities": abilities}

## The S-panel heuristic's phase_name: the state's phase (AIDecisionMaker passes the current one).
func _phase_name() -> String:
	match int(_gs.state.get("meta", {}).get("phase", 0)):
		GameStateData.Phase.COMMAND:
			return "command"
		GameStateData.Phase.MOVEMENT:
			return "movement"
		GameStateData.Phase.SHOOTING:
			return "shooting"
		GameStateData.Phase.CHARGE:
			return "charge"
		GameStateData.Phase.FIGHT:
			return "fight"
	return "command"

func _read_gz_json(path: String):
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.is_empty():
		return null
	var raw := bytes.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP)
	return JSON.parse_string(raw.get_string_from_utf8())
