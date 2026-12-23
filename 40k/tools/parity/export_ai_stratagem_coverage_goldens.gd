extends SceneTree
# Parity oracle (session AI1): does Godot's AI use each Codex: Orks / Codex: Adeptus Custodes
# detachment stratagem on a state where it is legal, and on which states? The recorded games
# play only a few detachments (Kult of Speed, Blitz Brigade, Lions of the Emperor, Guardians of
# the Throne, Null Maiden Vigil), so most detachment stratagems are never offered there. This
# exporter asks the AI on the recorded states with the decider's detachment swapped to EVERY
# detachment of its codex:
#
#   window    AIDecisionMaker.decide_window_stratagem(decider, window_id, offers, ctx) at every
#             --stride-th recorded AI window decision of each window id (all of the rarer ones:
#             see ALWAYS), on the state before the action that opened it, with the recorded ctx
#             and the offers StratagemManager.get_all_window_offers computes on the swapped state
#             (stratagems, detachment-rule cards, datasheet abilities); the whole list, then each
#             offer alone when there are several (so a stratagem outranked by another is still
#             asked about on its own).
#   proactive AIDecisionMaker.evaluate_proactive_faction_stratagems(snapshot, p, phase) at every
#             Command / Movement / Fight phase entry, for both players (the Shooting phase has its
#             own exporter, export_ai_shooting_window_goldens.gd).
#
# --mode=synth instead asks, at every --stride-th Command / Movement / Charge / Fight phase entry,
# the windows those games never opened with an offer (their ctx built as the phases build it, per
# unit): movement_phase_start, unit_selected_to_move (fall_back), enemy_selected_to_fall_back,
# unit_ended_normal_move / unit_ended_advance_move, unit_selected_to_ingress, enemy_ended_move;
# charge_phase_start / charge_phase_end, unit_declares_charge, enemy_declares_charge,
# unit_ended_charge_move; unit_selected_to_fight, unit_selected_to_pile_in /
# unit_selected_to_consolidate, enemy_targets_unit_fight, enemy_has_fought; battle_shock_step_start;
# and the event windows unit_destroyed, enemy_unit_has_attacked, unit_battle_shocked (ctx only:
# the unit is not destroyed / shocked in the state). Same samples, variants and pokes.
#
# --mode=events: at every --stride-th Fight phase entry, per player and per own alive unit U (V = the
# next one, or an Attached unit's head in turn), the state with U destroyed (every model alive = false) and V battle-shocked
# (flags.battle_shocked), then unit_destroyed {unit_id: U}, enemy_unit_has_attacked {destroyed: [U]}
# and unit_battle_shocked {unit_id: V} (FLYIN' HEADBUTT, INFESTED WAR ZONE, BREAKIN' HEADS, VICTORY
# BEFORE DEATH need a really destroyed / shocked unit). --dets=a,b restricts the detachment swaps.
#
# A recorded window whose phase (phase_type) is not the state's yet (fight_phase_start and phase_start
# are decided while the phase is entered, before its phase event is recorded) gets a meta.phase poke
# to that phase. --windows=a,b restricts recorded mode to those window ids (no proactive passes).
#
# Variants per sample: "base" (the detachment swap only) and "kw" (both players at 6 CP and every
# unit given the keywords the Orks / Custodes stratagems gate on: KW_POKE); --variants=base,kw,kw2
# adds "kw2" (also KW2_POKE). The swaps
# and pokes are recorded as state diffs; the TS test applies the same. The AI statics are reset
# before every call (a fresh memory, as the TS test asks it).
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"; R=$PWD/web/packages/engine/test/fixtures/replay
#   godot --headless --path 40k -s tools/parity/export_ai_stratagem_coverage_goldens.gd -- \
#       --bundles=$R/g03_....json.gz,... --stride=6 --out=/tmp/sc.json
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-ai-stratagem-coverage-goldens"
const FORMAT_VERSION := 1
const COMMAND := 6
const MOVEMENT := 7
const FIGHT := 10
const PROACTIVE_PHASES := {COMMAND: "command", MOVEMENT: "movement", FIGHT: "fight"}
const FACTIONS := ["Orks", "Adeptus Custodes"]
# Window ids recorded often: every --stride-th record; every other window id: every record.
const FREQUENT := ["unit_selected_to_move", "unit_selected_to_shoot", "fight_phase_start", "movement_phase_end",
	"fight_phase_end", "command_phase_main"]
# The keywords the Orks / Custodes detachment stratagems and their AI scorers gate on.
const KW_POKE := ["GRAV-ASSAULT", "PROSECUTOR SQUAD", "WITCHSEEKER SQUAD", "VIGILATOR SQUAD", "TERMINATOR", "MEK GUNZ",
	"AIRCRAFT", "DEFFKOPTAS", "MEGANOBZ", "NOBZ", "SPEED FREEKS", "FLASH GITZ", "TANKBUSTAS", "BREAKA BOYZ",
	"BEAST SNAGGA", "GRETCHIN", "GROTS", "BIG MEK", "WARBOSS", "MOUNTED", "BATTLELINE", "WARTRAKKS", "WAGON",
	"KILL RIG", "CUSTODIAN WARDENS", "ANATHEMA PSYKANA", "TRUSTED SENTINEL", "PSYKER", "WALKER", "DREADNOUGHT"]
# "kw2" variant: the kw pokes plus the keywords the rest gate on (BOYZ: UNBRIDLED CARNAGE, 'ERE WE GO,
# WHILE THEIR BACKS ARE TURNED; VEHICLE: MOW 'EM DOWN; RUKKATRUKK SQUIGBUGGIES: DELICIOUS EATING SQUIGS; ...).
const KW2_POKE := ["BOYZ", "KOMMANDOS", "STORMBOYZ", "VEHICLE", "RUKKATRUKK SQUIGBUGGIES", "INFANTRY", "MOUNTED", "ORKS"]
const ALL_VARIANTS := ["base", "kw", "kw2"]
var VARIANTS := ["base", "kw"]  # --variants=a,b
const CHARGE := 9
const SYNTH_PHASES := [COMMAND, MOVEMENT, CHARGE, FIGHT]

var _out_path := ""
var _bundles: PackedStringArray = []
var _stride := 6
var _mode := "recorded"
var _only_windows: PackedStringArray = []
var _only_dets: PackedStringArray = []
var _allow_dirty := false
var _frames := 0
var _done := false

var _dir := ""  # the current bundle's directory name (replay, replay-extra)
var _gs
var _sm
var _dets := {}  # faction name -> [detachment names] (sorted)
var DM  # AIDecisionMaker.gd, loaded at run time (it names autoloads)

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--bundles="):
			_bundles = s.split("=", true, 1)[1].split(",", false)
		elif s.begins_with("--stride="):
			_stride = max(1, int(s.split("=", true, 1)[1]))
		elif s.begins_with("--dets="):
			_only_dets = s.split("=", true, 1)[1].split(",", false)
		elif s.begins_with("--windows="):
			_only_windows = s.split("=", true, 1)[1].split(",", false)
		elif s.begins_with("--variants="):
			VARIANTS = Array(s.split("=", true, 1)[1].split(",", false))
			for v in VARIANTS:
				assert(v in ALL_VARIANTS, "unknown variant %s" % v)
		elif s.begins_with("--mode="):
			_mode = s.split("=", true, 1)[1]
		elif s == "--allow-dirty":
			_allow_dirty = true

func _process(_delta: float) -> bool:
	# Autoloads are ready after the first frame.
	_frames += 1
	if _frames < 2 or _done:
		return _done
	_done = true
	var code := _run()
	quit(code)
	return true

func _run() -> int:
	if _out_path == "" or _bundles.is_empty():
		push_error("[AiStratCov] usage: --bundles=a.json.gz,b.json.gz --out=file.json [--stride=N]")
		return 2
	var commit := Lib.git_commit()
	if commit.ends_with("-dirty") and not _allow_dirty:
		push_error("[AiStratCov] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
		return 3
	_gs = root.get_node("GameState")
	_sm = root.get_node("StratagemManager")
	DM = load("res://scripts/AIDecisionMaker.gd")
	GameConstants.edition = 11
	if _sm._faction_loader == null:
		_sm._init_faction_loader()
	for f in FACTIONS:
		var names: Array = _sm._faction_loader.load_all_faction_stratagems(f).keys()
		names = names.filter(func(n): return str(n) != "")
		names.sort()
		_dets[f] = names
		print("[AiStratCov] %s: %d detachments %s" % [f, names.size(), str(names)])
	var out := {
		"header": Lib.header("ai_stratagem_coverage", {"format": FORMAT, "format_version": FORMAT_VERSION}),
		"detachments": _dets,
		"mode": _mode,
		"samples": [],
	}
	var t0 := Time.get_ticks_msec()
	for path in _bundles:
		var b = _read_gz_json(path)
		if not b is Dictionary:
			push_error("[AiStratCov] cannot read %s" % path)
			return 2
		_dir = path.get_base_dir().get_file()
		var n := _bundle(b, path.get_file(), out.samples)
		print("[AiStratCov] %s: %d samples (%d ms)" % [path.get_file(), n, Time.get_ticks_msec() - t0])
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	var calls := 0
	var offered := {}
	var used := {}
	for s in out.samples:
		calls += s.calls.size()
		for c in s.calls:
			for o in c.get("offers", []):
				var sid := str(o.get("stratagem_id", ""))
				offered[sid] = int(offered.get(sid, 0)) + 1
			var d: Dictionary = c.get("decision", {})
			var used_id := str(d.get("stratagem_id", "")) if (c.kind == "proactive" or d.get("use", false)) else ""
			if used_id != "":
				used[used_id] = int(used.get(used_id, 0)) + 1
	var ids: Array = offered.keys()
	ids.sort()
	for sid in ids:
		print("[AiStratCov] offer %s: offered %d, used %d" % [sid, offered[sid], int(used.get(sid, 0))])
	for sid in used:
		if not offered.has(sid):
			print("[AiStratCov] proactive %s: used %d" % [sid, used[sid]])
	print("[AiStratCov] wrote %s (%d samples, %d calls)" % [_out_path, out.samples.size(), calls])
	return 0

# ───────────────────────────────────────────────────── bundle replay ──

func _bundle(b: Dictionary, file: String, samples: Array) -> int:
	_gs.state = b.get("initial_snapshot", {}).duplicate(true)
	var actions: Array = b.get("actions", [])
	var events: Array = b.get("phase_events", [])
	# Recorded window decisions by the position they were made at (before action next_action_index,
	# after phase_events_before events), strided per window id.
	var windows := {}
	var seen := {}
	for w in b.get("ai_window_decisions", []):
		var wid := str(w.get("window_id", ""))
		if not _only_windows.is_empty() and not wid in _only_windows:
			continue
		seen[wid] = int(seen.get(wid, 0)) + 1
		if wid in FREQUENT and (int(seen[wid]) - 1) % _stride != 0:
			continue
		var key := "%d:%d" % [int(w.get("next_action_index", -1)), int(w.get("phase_events_before", -1))]
		if not windows.has(key):
			windows[key] = []
		windows[key].append(w)
	var ai := 0
	var ei := 0
	var n := 0
	var synth_seen := {}
	if _mode == "synth" or _mode == "events":
		windows.clear()
	while true:
		var key := "%d:%d" % [ai, ei]
		if windows.has(key):
			var saved: Dictionary = _gs.state.duplicate(true)
			for w in windows[key]:
				var extra: Array = []
				if int(w.get("phase_type", -1)) >= 0 and int(w.phase_type) != int(saved.get("meta", {}).get("phase", -1)):
					extra.append({"op": "set", "path": "meta.phase", "value": int(w.phase_type)})
				n += _samples_at({"file": file, "actions": ai, "events": ei}, saved, int(w.player), samples,
					func(s): _window(s.calls, int(w.player), str(w.window_id), w.get("ctx", {})), extra)
			windows.erase(key)
			_gs.state = saved
		if ei < events.size() and int(events[ei].get("after_action_index", -2)) == ai - 1:
			_gs.state = _apply(_gs.state, events[ei].get("state_diffs", []))
			ei += 1
			var ph := int(_gs.state.meta.phase)
			if _mode == "events":
				if ph == FIGHT:
					synth_seen[ph] = int(synth_seen.get(ph, 0)) + 1
					if (int(synth_seen[ph]) - 1) % _stride == 0:
						var saved4: Dictionary = _gs.state.duplicate(true)
						var at4 := {"file": file, "actions": ai, "events": ei}
						for p in [1, 2]:
							var own: Array = _owned_alive(saved4, p)
							# The battle-shocked unit: an Attached unit's head where there is one (BREAKIN' HEADS needs one), in turn.
							var heads: Array = own.filter(func(x): return not saved4.units[x].get("attachment_data", {}).get("attached_characters", []).is_empty())
							for k in range(own.size()):
								var u: String = own[k]
								var v: String = heads[k % heads.size()] if not heads.is_empty() else own[(k + 1) % own.size()]
								if v == u:
									v = own[(k + 1) % own.size()]
								var extra := _kill_pokes(saved4, u)
								extra.append({"op": "set", "path": "units.%s.flags.battle_shocked" % v, "value": true})
								n += _samples_at(at4, saved4, p, samples, func(s): _events(s.calls, p, u, v), extra)
						_gs.state = saved4
				continue
			if _mode == "synth":
				if SYNTH_PHASES.has(ph):
					synth_seen[ph] = int(synth_seen.get(ph, 0)) + 1
					if (int(synth_seen[ph]) - 1) % _stride == 0:
						var saved3: Dictionary = _gs.state.duplicate(true)
						var at3 := {"file": file, "actions": ai, "events": ei}
						for p in [1, 2]:
							n += _samples_at(at3, saved3, p, samples, func(s): _synth(s.calls, p, ph))
						_gs.state = saved3
				continue
			if PROACTIVE_PHASES.has(ph) and _only_windows.is_empty():
				var saved2: Dictionary = _gs.state.duplicate(true)
				var at := {"file": file, "actions": ai, "events": ei}
				for p in [1, 2]:
					n += _samples_at(at, saved2, p, samples, func(s): _proactive(s.calls, p, PROACTIVE_PHASES[ph]))
				_gs.state = saved2
			continue
		if ai >= actions.size():
			break
		var a: Dictionary = actions[ai]
		_gs.state = _apply(_gs.state, a.get("action", {}).get("_replay_diffs", []))
		_gs.state = _apply(_gs.state, a.get("unrecorded_diffs", []))
		ai += 1
	if not windows.is_empty():
		push_warning("[AiStratCov] %s: %d window positions not reached" % [file, windows.size()])
	return n

## One sample per (detachment of player p's codex, variant): the pokes, then `ask` fills s.calls.
func _samples_at(at: Dictionary, saved: Dictionary, p: int, samples: Array, ask: Callable, extra: Array = []) -> int:
	var f := str(saved.get("factions", {}).get(str(p), {}).get("name", ""))
	if not _dets.has(f):
		return 0
	var n := 0
	for det in _dets[f]:
		if not _only_dets.is_empty() and not det in _only_dets:
			continue
		for variant in VARIANTS:
			var pokes := extra + _pokes(saved, p, det, variant)
			_load(saved, pokes)
			var s := {"at": at.merged({"dir": _dir}), "player": p, "detachment": det, "variant": variant, "pokes": pokes, "calls": []}
			ask.call(s)
			if not s.calls.is_empty():
				samples.append(s)
				n += 1
	_gs.state = saved
	return n

func _apply(st: Dictionary, diffs) -> Dictionary:
	if not diffs is Array or diffs.is_empty():
		return st
	_gs.state = st
	_gs.apply_state_changes(diffs)
	return _gs.state

# ─────────────────────────────────────────────────────────── sample ──

func _pokes(st: Dictionary, p: int, det: String, variant: String) -> Array:
	var out: Array = [{"op": "set", "path": "factions.%d.detachment" % p, "value": det}]
	if variant != "base":
		for q in ["1", "2"]:
			out.append({"op": "set", "path": "players.%s.cp" % q, "value": 6})
	if variant == "kw" or variant == "kw2":
		var ids: Array = st.get("units", {}).keys()
		ids.sort()
		for uid in ids:
			var kws: Array = st.units[uid].get("meta", {}).get("keywords", []).duplicate()
			for kw in KW_POKE + (KW2_POKE if variant == "kw2" else []):
				if not kw in kws:
					kws.append(kw)
			out.append({"op": "set", "path": "units.%s.meta.keywords" % uid, "value": kws})
	return out

func _load(st: Dictionary, pokes: Array) -> void:
	_gs.state = st.duplicate(true)
	if not pokes.is_empty():
		_gs.apply_state_changes(pokes.duplicate(true))
	_gs.load_from_snapshot(_gs.state.duplicate(true))
	_sm.load_all_faction_stratagems()

func _reset_ai() -> void:
	DM.reset_caches()
	DM.clear_all_plans()
	DM.clear_all_profiles()
	DM.reset_army_archetype_cache()

func _proactive(calls: Array, p: int, phase_name: String) -> void:
	_reset_ai()
	var d: Dictionary = DM.evaluate_proactive_faction_stratagems(_gs.create_snapshot(false), p, phase_name)
	calls.append({"kind": "proactive", "player": p, "phase_name": phase_name, "decision": _json_safe(d)})

func _window(calls: Array, p: int, w: String, ctx: Dictionary) -> void:
	var offers: Array = _sm.get_all_window_offers(p, w, ctx)
	if offers.is_empty():
		return
	_reset_ai()
	var d: Dictionary = DM.decide_window_stratagem(p, w, offers.duplicate(true), ctx.duplicate(true))
	calls.append({"kind": "window", "player": p, "window_id": w, "ctx": _json_safe(ctx), "offers": _json_safe(offers), "decision": _json_safe(d)})
	if offers.size() > 1:
		for o in offers:
			_reset_ai()
			var d1: Dictionary = DM.decide_window_stratagem(p, w, [o.duplicate(true)], ctx.duplicate(true))
			calls.append({"kind": "window", "player": p, "window_id": w, "ctx": _json_safe(ctx), "offers": _json_safe([o]), "decision": _json_safe(d1)})

## --mode=synth: the windows player p decides in phase `ph` (see the header), ctx as the phases build it.
func _synth(calls: Array, p: int, ph: int) -> void:
	var active := int(_gs.state.meta.get("active_player", 1))
	var own: Array = _units(p, true)
	var enemies: Array = _units(p, false)
	var mine := p == active
	match ph:
		COMMAND:
			if mine:
				_window(calls, p, "battle_shock_step_start", {"phase": "command", "units_needing_test": own})
		MOVEMENT:
			_window(calls, p, "movement_phase_start", {"phase": "movement"})
			if mine:
				for u in own:
					_window(calls, p, "unit_selected_to_move", {"phase": "movement", "unit_id": u, "move_type": "fall_back"})
					_window(calls, p, "unit_ended_normal_move", {"phase": "movement", "unit_id": u, "sm11e_from_positions": {}})
					_window(calls, p, "unit_ended_advance_move", {"phase": "movement", "unit_id": u, "sm11e_from_positions": {}})
					_window(calls, p, "unit_selected_to_ingress", {"phase": "movement", "unit_id": u})
			else:
				for e in enemies:
					_window(calls, p, "enemy_selected_to_fall_back", {"phase": "movement", "enemy_unit_id": e})
					_window(calls, p, "enemy_ended_move", {"phase": "movement", "enemy_unit_id": e, "move_type": "normal",
						"continue_active_abilities": [], "engagement_at_phase_start": {}})
		CHARGE:
			if mine:
				for u in own:
					_window(calls, p, "unit_declares_charge", {"phase": "charge", "unit_id": u, "target_unit_ids": enemies.slice(0, 2)})
					_window(calls, p, "unit_ended_charge_move", {"phase": "charge", "unit_id": u})
			else:
				_window(calls, p, "charge_phase_start", {"phase": "charge"})
				_window(calls, p, "charge_phase_end", {"phase": "charge"})
				for e in enemies:
					_window(calls, p, "enemy_declares_charge", {"phase": "charge", "unit_id": e, "enemy_unit_id": e, "target_unit_ids": own.slice(0, 2)})
		FIGHT:
			for u in own:
				_window(calls, p, "unit_selected_to_fight", {"phase": "fight", "unit_id": u})
				_window(calls, p, "unit_selected_to_pile_in", {"phase": "fight", "unit_id": u, "step_kind": "pile_in"})
				_window(calls, p, "unit_selected_to_consolidate", {"phase": "fight", "unit_id": u, "step_kind": "consolidate"})
				for e in enemies.slice(0, 2):
					_window(calls, p, "enemy_targets_unit_fight", {"phase": "fight", "attacker_unit_id": e, "target_unit_ids": [u]})
			for e in enemies:
				_window(calls, p, "enemy_has_fought", {"phase": "fight", "enemy_unit_id": e, "attacker_unit_id": e})
			# Event windows (any phase; asked here once per sample).
			for u in own:
				_window(calls, p, "unit_destroyed", {"unit_id": u, "attacker_unit_id": enemies[0] if not enemies.is_empty() else ""})
				_window(calls, p, "unit_battle_shocked", {"unit_id": u})
			for e in enemies.slice(0, 3):
				_window(calls, p, "enemy_unit_has_attacked", {"attacker_unit_id": e, "destroyed_unit_ids": own.slice(0, 1)})

func _alive(uid: String) -> bool:
	var u: Dictionary = _gs.state.units.get(uid, {})
	if u.is_empty() or u.get("embarked_in", null) != null:
		return false
	for m in u.get("models", []):
		if m.get("alive", true):
			return true
	return false

func _units(p: int, mine: bool) -> Array:
	var ids: Array = []
	for uid in _gs.state.get("units", {}):
		var o := int(_gs.state.units[uid].get("owner", 0))
		if ((o == p) if mine else (o != p and o != 0)) and _alive(str(uid)):
			ids.append(str(uid))
	ids.sort()
	return ids

## --mode=events helpers.
func _owned_alive(st: Dictionary, p: int) -> Array:
	var ids: Array = []
	for uid in st.get("units", {}):
		var u: Dictionary = st.units[uid]
		if int(u.get("owner", 0)) == p and u.get("embarked_in", null) == null and _alive_in(u):
			ids.append(str(uid))
	ids.sort()
	return ids

func _alive_in(u: Dictionary) -> bool:
	for m in u.get("models", []):
		if m.get("alive", true):
			return true
	return false

func _kill_pokes(st: Dictionary, uid: String) -> Array:
	var out: Array = []
	var models: Array = st.units[uid].get("models", [])
	for i in range(models.size()):
		out.append({"op": "set", "path": "units.%s.models.%d.alive" % [uid, i], "value": false})
	return out

func _events(calls: Array, p: int, u: String, v: String) -> void:
	var enemies: Array = _units(p, false)
	var att := str(enemies[0]) if not enemies.is_empty() else ""
	_window(calls, p, "unit_destroyed", {"unit_id": u, "attacker_unit_id": att})
	if att != "":
		_window(calls, p, "enemy_unit_has_attacked", {"attacker_unit_id": att, "destroyed_unit_ids": [u]})
	_window(calls, p, "unit_battle_shocked", {"unit_id": v})

## JSON round trip (Callables / objects dropped the way the writer would refuse them).
func _json_safe(v):
	return JSON.parse_string(JSON.stringify(v))

func _read_gz_json(path: String):
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.is_empty():
		return null
	var raw := bytes.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP)
	return JSON.parse_string(raw.get_string_from_utf8())
