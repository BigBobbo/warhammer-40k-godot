extends SceneTree
# Parity oracle (session AI1): the AI's answers to every Codex: Orks / Codex:
# Adeptus Custodes SHOOTING-phase stratagem and ability offer, for EVERY
# detachment of both codexes (the recorded games only play Kult of Speed and
# Lions of the Emperor):
#
#   window    AIDecisionMaker.decide_window_stratagem(active, w, offers, ctx)
#             for w = unit_selected_to_shoot ({phase, unit_id}) and
#             unit_has_shot ({phase, unit_id, hit_unit_ids, wounded_unit_ids,
#             hit_by_weapon}), per own alive unit of the active player, and
#             decide_window_stratagem(defender, enemy_has_shot, ...) per alive
#             attacker, with
#             StratagemManager.get_all_window_offers' own offers (stratagems,
#             detachment-rule cards, datasheet abilities); the whole list, then
#             each offer alone when there are several.
#   proactive AIDecisionMaker.evaluate_proactive_faction_stratagems(snapshot,
#             active, "shooting") once per sample (the faction rows with no
#             window: GILDED CHAMPION, HONOURED INTERRED).
#   reactive  AIDecisionMaker.evaluate_reactive_stratagem(defender, available,
#             [unit], snapshot): the enemy_targets_unit_shooting fold-in, with
#             StratagemManager.get_reactive_stratagems_for_shooting(defender,
#             [unit], {attacker_unit_id}) filtered as
#             ShootingPhase._filter_reactive_entries_usable does, per own alive
#             unit of the defender x the first 3 alive attackers.
#
# States: every --stride-th Shooting-phase entry (phase event) of the given
# replay bundles, each with pokes (recorded as state diffs; the TS test applies
# the same): factions.<p>.detachment set to one detachment of that player's
# codex (all detachments are cycled over the samples' variants); in the "cp"
# variant both players at 6 CP; in the "kw" variant 6 CP and the KW_POKE keywords; in
# "kw2" also the KW2 pokes (see KW2_POKE). The AI statics are reset before every
# call (reset_caches, plans, profiles, archetype cache): each answer is a fresh
# memory's, as the TS test asks it.
#
# Usage (repo root; refuses a dirty 40k/ unless --allow-dirty):
#   export PATH="$HOME/bin:$PATH"; R=$PWD/web/packages/engine/test/fixtures/replay
#   godot --headless --path 40k -s tools/parity/export_ai_shooting_window_goldens.gd -- \
#       --bundles=$R/g03_cvo_disruption_vs_purge_the_foe_2_4003.json.gz,... --stride=2 --out=/tmp/sw.json
#   gzip -9 -n -c /tmp/sw.json > web/packages/ai/test/fixtures/godot-ai-shooting-windows.json.gz
#
# Pure tooling: changes no game behaviour, writes nothing into res://.

const Lib = preload("res://tools/parity/data_goldens_lib.gd")
const FORMAT := "w40k-ai-shooting-window-goldens"
const FORMAT_VERSION := 1
const SHOOTING := 8
const FACTIONS := ["Orks", "Adeptus Custodes"]
# "kw" variant: every unit also gets the keywords the shooting-window rows gate
# on (GRAV-ASSAULT, PROSECUTOR / WITCHSEEKER SQUAD, TERMINATOR, MEK GUNZ,
# AIRCRAFT, DEFFKOPTAS, MEGANOBZ, NOBZ, SPEED FREEKS, FLASH GITZ, TANKBUSTAS,
# BREAKA BOYZ), so every detachment's row can be offered.
const KW_POKE := ["GRAV-ASSAULT", "PROSECUTOR SQUAD", "WITCHSEEKER SQUAD", "TERMINATOR", "MEK GUNZ", "AIRCRAFT",
	"DEFFKOPTAS", "MEGANOBZ", "NOBZ", "SPEED FREEKS", "FLASH GITZ", "TANKBUSTAS", "BREAKA BOYZ"]
# "kw2" variant: the kw pokes plus what the remaining rows need: BEAST SNAGGA (GOADED INTO
# ACTION), a [TORRENT] first ranged weapon on every unit (PURGATION SWEEP), every TRANSPORT
# with Firing Deck 3 and one friendly unit embarked (DRIVE-BY BUSTIN'), and a spent
# once-per-battle ability on every CHARACTER (GILDED CHAMPION).
const KW2_POKE := ["BEAST SNAGGA"]
const VARIANTS := ["base", "cp", "kw", "kw2"]

var _out_path := ""
var _bundles: PackedStringArray = []
var _stride := 2
var _allow_dirty := false
var _frames := 0
var _done := false

var _gs
var _sm
var _dets := {}  # faction name -> [detachment names] (sorted)
var DM  # DM.gd, loaded at run time (it names autoloads)

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		var s := str(a)
		if s.begins_with("--out="):
			_out_path = s.split("=", true, 1)[1]
		elif s.begins_with("--bundles="):
			_bundles = s.split("=", true, 1)[1].split(",", false)
		elif s.begins_with("--stride="):
			_stride = int(s.split("=", true, 1)[1])
		elif s == "--allow-dirty":
			_allow_dirty = true
	if _out_path == "":
		_out_path = "user://parity/godot-ai-shooting-windows.json"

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
		push_error("[AiShootWin] 40k/ has local changes (%s); refusing (pass --allow-dirty to override)" % commit)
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
		print("[AiShootWin] %s: %d detachments %s" % [f, names.size(), str(names)])
	var out := {
		"header": Lib.header("ai_shooting_windows", {"format": FORMAT, "format_version": FORMAT_VERSION}),
		"detachments": _dets,
		"samples": [],
	}
	var t0 := Time.get_ticks_msec()
	for path in _bundles:
		var b = _read_gz_json(path)
		if not b is Dictionary:
			push_error("[AiShootWin] cannot read %s" % path)
			return 2
		var n := _bundle(b, path.get_file(), out.samples)
		print("[AiShootWin] %s: %d samples (%d ms)" % [path.get_file(), n, Time.get_ticks_msec() - t0])
	if not Lib.write_text(_out_path, Lib.to_json(out)):
		return 2
	var calls := 0
	for s in out.samples:
		calls += s.calls.size()
	print("[AiShootWin] wrote %s (%d samples, %d calls)" % [_out_path, out.samples.size(), calls])
	return 0

# ───────────────────────────────────────────────────── bundle replay ──

func _bundle(b: Dictionary, file: String, samples: Array) -> int:
	_gs.state = b.get("initial_snapshot", {}).duplicate(true)
	var actions: Array = b.get("actions", [])
	var events: Array = b.get("phase_events", [])
	var ai := 0
	var ei := 0
	var n := 0
	var k := 0
	while true:
		if ei < events.size() and int(events[ei].get("after_action_index", -2)) == ai - 1:
			_gs.state = _apply(_gs.state, events[ei].get("state_diffs", []))
			ei += 1
			if int(_gs.state.meta.phase) == SHOOTING:
				k += 1
				if k % _stride == 0:
					var at := {"file": file, "actions": ai, "events": ei}
					var saved: Dictionary = _gs.state.duplicate(true)
					for variant in VARIANTS:
						var rot := (k / _stride) * VARIANTS.size() + VARIANTS.find(variant)
						var reps := _max_dets(saved)
						for r in range(reps):
							samples.append(_sample(at, variant, saved, rot + r))
							n += 1
					_gs.state = saved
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

func _max_dets(st: Dictionary) -> int:
	var m := 1
	for p in ["1", "2"]:
		var f := str(st.get("factions", {}).get(p, {}).get("name", ""))
		if _dets.has(f):
			m = max(m, _dets[f].size())
	return m

# ─────────────────────────────────────────────────────────── sample ──

func _pokes(st: Dictionary, variant: String, rot: int) -> Array:
	var out: Array = []
	for p in ["1", "2"]:
		var f := str(st.get("factions", {}).get(p, {}).get("name", ""))
		if _dets.has(f) and not _dets[f].is_empty():
			var names: Array = _dets[f]
			out.append({"op": "set", "path": "factions.%s.detachment" % p, "value": names[rot % names.size()]})
		if variant != "base":
			out.append({"op": "set", "path": "players.%s.cp" % p, "value": 6})
	if variant == "kw" or variant == "kw2":
		var ids: Array = st.get("units", {}).keys()
		ids.sort()
		var embarked := {}
		for uid in ids:
			var u: Dictionary = st.units[uid]
			var kws: Array = u.get("meta", {}).get("keywords", []).duplicate()
			for kw in KW_POKE + (KW2_POKE if variant == "kw2" else []):
				if not kw in kws:
					kws.append(kw)
			out.append({"op": "set", "path": "units.%s.meta.keywords" % uid, "value": kws})
			if variant != "kw2":
				continue
			var weapons: Array = u.get("meta", {}).get("weapons", [])
			for wi in range(weapons.size()):
				if str(weapons[wi].get("type", "")).to_lower() == "ranged":
					out.append({"op": "set", "path": "units.%s.meta.weapons.%d.special_rules" % [uid, wi],
						"value": (str(weapons[wi].get("special_rules", "")) + ", torrent").trim_prefix(", ")})
					break
			if "CHARACTER" in kws:
				out.append({"op": "set", "path": "unit_ability_manager.once_per_battle_used.%s:Test Once Ability" % uid, "value": true})
		if variant == "kw2":
			for tid in ids:
				var t: Dictionary = st.units[tid]
				if not t.has("transport_data") or t.get("embarked_in", null) != null or not _alive_in(t):
					continue
				for eid in ids:
					var e: Dictionary = st.units[eid]
					if eid == tid or embarked.has(eid) or int(e.get("owner", 0)) != int(t.get("owner", 0)) or e.has("transport_data") \
							or e.get("embarked_in", null) != null or not _alive_in(e) or "CHARACTER" in e.get("meta", {}).get("keywords", []):
						continue
					embarked[eid] = true
					out.append({"op": "set", "path": "units.%s.transport_data.firing_deck" % tid, "value": 3})
					out.append({"op": "set", "path": "units.%s.transport_data.embarked_units" % tid, "value": [eid]})
					out.append({"op": "set", "path": "units.%s.embarked_in" % eid, "value": tid})
					break
	return out

func _alive_in(u: Dictionary) -> bool:
	for m in u.get("models", []):
		if m.get("alive", true):
			return true
	return false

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

func _sample(at: Dictionary, variant: String, saved: Dictionary, rot: int) -> Dictionary:
	var pokes := _pokes(saved, variant, rot)
	_load(saved, pokes)
	var s := {"at": at, "variant": variant, "pokes": pokes, "calls": []}
	var active := int(_gs.state.meta.get("active_player", 1))
	var defender := 2 if active == 1 else 1
	var enemies := _units(active, false)
	# Proactive faction stratagems of the Shooting phase (no window: GILDED CHAMPION, HONOURED INTERRED).
	_reset_ai()
	var pro: Dictionary = DM.evaluate_proactive_faction_stratagems(_gs.create_snapshot(false), active, "shooting")
	s.calls.append({"kind": "proactive", "player": active, "phase_name": "shooting", "decision": _json_safe(pro)})
	# Attacker windows.
	for u in _units(active, true):
		var ctx_sel := {"phase": "shooting", "unit_id": u}
		_window(s.calls, active, "unit_selected_to_shoot", ctx_sel)
		var hit: Array = enemies.slice(0, 2)
		var ctx_shot := {"phase": "shooting", "unit_id": u, "hit_unit_ids": hit,
			"wounded_unit_ids": hit.slice(0, 1), "hit_by_weapon": {}}
		_window(s.calls, active, "unit_has_shot", ctx_shot)
	# Defender reactive fold-in, and its enemy_has_shot window.
	var attackers: Array = _units(defender, false).slice(0, 3)
	var own_d: Array = _units(defender, true)
	for att in _units(defender, false):
		var hit_d: Array = own_d.slice(0, 2)
		_window(s.calls, defender, "enemy_has_shot", {"phase": "shooting", "attacker_unit_id": att,
			"hit_unit_ids": hit_d, "wounded_unit_ids": hit_d.slice(0, 1), "targeted_unit_ids": hit_d,
			"models_destroyed_unit_ids": [], "destroyed_unit_ids": []})
	for t in _units(defender, true):
		for att in attackers:
			var avail: Array = _sm.get_reactive_stratagems_for_shooting(defender, [t], {"attacker_unit_id": att})
			avail = _filter_usable(defender, avail)
			if avail.is_empty():
				continue
			_reset_ai()
			var d: Dictionary = DM.evaluate_reactive_stratagem(defender, avail.duplicate(true), [t], _gs.create_snapshot(false))
			s.calls.append({"kind": "reactive", "player": defender, "attacker_unit_id": att, "target_unit_ids": [t],
				"available": _json_safe(avail), "decision": _json_safe(d)})
	_gs.state = saved
	return s

func _window(calls: Array, p: int, w: String, ctx: Dictionary) -> void:
	var offers: Array = _sm.get_all_window_offers(p, w, ctx)
	if offers.is_empty():
		return
	_reset_ai()
	var d: Dictionary = DM.decide_window_stratagem(p, w, offers.duplicate(true), ctx.duplicate(true))
	calls.append({"kind": "window", "player": p, "window_id": w, "ctx": ctx, "offers": _json_safe(offers), "decision": _json_safe(d)})
	if offers.size() > 1:
		for o in offers:
			_reset_ai()
			var d1: Dictionary = DM.decide_window_stratagem(p, w, [o.duplicate(true)], ctx.duplicate(true))
			calls.append({"kind": "window", "player": p, "window_id": w, "ctx": ctx, "offers": _json_safe([o]), "decision": _json_safe(d1)})

## ShootingPhase._filter_reactive_entries_usable (the phase is not running here).
func _filter_usable(defending_player: int, available: Array) -> Array:
	var out: Array = []
	for entry in available:
		var sid := str(entry.get("stratagem", {}).get("id", ""))
		if entry.has("window_id"):
			out.append(entry)
			continue
		var units: Array = []
		for uid in entry.get("eligible_units", []):
			if _sm.can_use_stratagem(defending_player, sid, str(uid)).get("can_use", false):
				units.append(uid)
		if units.is_empty():
			continue
		var kept: Dictionary = entry.duplicate()
		kept["eligible_units"] = units
		out.append(kept)
	return out

## JSON round trip (Callables / objects dropped the way the writer would refuse them).
func _json_safe(v):
	return JSON.parse_string(JSON.stringify(v))

func _read_gz_json(path: String):
	var bytes := FileAccess.get_file_as_bytes(path)
	if bytes.is_empty():
		return null
	var raw := bytes.decompress_dynamic(-1, FileAccess.COMPRESSION_GZIP)
	return JSON.parse_string(raw.get_string_from_utf8())
